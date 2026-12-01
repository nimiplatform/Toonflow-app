import axios, { AxiosError, type AxiosAdapter } from "axios";
import type { NimiAppSession, NimiAppScope } from "@nimiplatform/kit/core/app-session";
import { integrationId, workspaceOperations, chunkBytes, maxTransferBytes, type WorkspaceRequest } from "../../../../src-electron/workspaceContract";

const shipped = import.meta.glob("../../../../build/nodes/*.umd.js", { eager: true, query: "?url", import: "default" }) as Record<string, string>;
export const nodeAssets = Object.fromEntries(
  Object.entries(shipped).map(([file, url]) => [
    file
      .split("/")
      .pop()!
      .replace(/\.umd\.js$/, ""),
    url,
  ]),
);
type Peer = { scope: NimiAppScope; target: string };
type Packet = { handle: string; size: number; status: number; mime: string; revision: string; encoding: string };

async function invoke(peer: Peer, op: string, input: object, signal: AbortSignal) {
  signal.throwIfAborted();
  const api = peer.scope.client.integration;
  let call = await api.invoke({ targetRef: peer.target, operation: op, inputJson: JSON.stringify(input) });
  while (call.status === "accepted") {
    await new Promise<void>((r) => setTimeout(r, 100));
    signal.throwIfAborted();
    call = await api.getCall({ callId: call.callId });
  }
  if (call.status !== "completed") throw new Error(call.errorCode || "主电脑未完成操作");
  return JSON.parse(call.resultJson);
}

function decode(chunk: string) {
  return Uint8Array.from(atob(chunk), (c) => c.charCodeAt(0));
}
function encode(bytes: Uint8Array) {
  let raw = "";
  for (let i = 0; i < bytes.length; i += 8192) raw += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(raw);
}

export function installWorkspaceTransport(session: NimiAppSession) {
  const original = axios.defaults.adapter;
  let selected: Promise<Peer> | undefined;
  let previous: NimiAppScope | undefined;
  async function connect(scope: NimiAppScope) {
    const targets = (await scope.client.integration.listCatalog()).filter(
      (row) => row.integrationId === integrationId && row.available && row.permittedOperations.includes("toonflow.projects.list"),
    );
    if (targets.length !== 1)
      throw new Error(
        targets.length
          ? "有多个 Toonflow 工作区可用，请在 Home 的集成权限中选择一个"
          : "请在主电脑打开 Toonflow，并在 Nimi Home 允许此网页访问工作区",
      );
    scope.signal.throwIfAborted();
    return { scope, target: targets[0]!.targetRef };
  }
  const adapter: AxiosAdapter = async (config) => {
    const url = new URL(axios.getUri(config), location.href);
    if (url.origin !== location.origin || !url.pathname.startsWith("/api/")) return axios.getAdapter(original)(config);
    const state = session.getSnapshot().runtime;
    if (state.status !== "connected") throw new Error("工作区已断开，请重新连接主电脑");
    const scope = state.scope;
    if (previous !== scope) {
      selected = undefined;
      previous = scope;
    }
    selected ??= connect(scope).catch((cause) => {
      if (previous === scope) selected = undefined;
      throw cause;
    });
    const peer = await selected;
    const signal = AbortSignal.any([scope.signal, ...(config.signal ? [config.signal as AbortSignal] : [])]);
    const method = (config.method ?? "get").toUpperCase();
    const route = workspaceOperations.find((row) => row[1] === method && row[2] === url.pathname);
    if (!route) throw new Error("此操作需要在 Toonflow 桌面端完成");
    const params = Object.fromEntries(url.searchParams);
    const binary = String(config.headers.get("content-type") ?? "").startsWith("application/octet-stream");
    const body = config.data;
    const data: WorkspaceRequest = { params, binary };
    const handles: string[] = [];
    try {
      if (binary || (typeof body === "string" && new TextEncoder().encode(body).length > 60000)) {
        const buffer =
          body instanceof Blob ? await body.arrayBuffer() : body instanceof ArrayBuffer ? body : new TextEncoder().encode(String(body)).buffer;
        if (buffer.byteLength > maxTransferBytes) throw new Error("项目文件超过 100 MiB");
        const { handle } = await invoke(peer, "toonflow.upload.begin", {}, signal);
        handles.push(handle);
        data.upload = handle;
        const bytes = new Uint8Array(buffer);
        for (let i = 0; i < bytes.length; i += chunkBytes)
          await invoke(peer, "toonflow.upload.append", { handle, offset: i, chunk: encode(bytes.subarray(i, i + chunkBytes)) }, signal);
      } else if (body !== undefined && body !== null) data.body = typeof body === "string" ? body : JSON.stringify(body);
      const packet: Packet = await invoke(peer, route[0], data, signal);
      handles.push(packet.handle);
      if (!Number.isSafeInteger(packet.size) || packet.size < 0 || packet.size > maxTransferBytes) throw new Error("主电脑返回的文件大小无效");
      const bytes = new Uint8Array(packet.size);
      for (let i = 0; i < bytes.length; ) {
        const result = await invoke(peer, "toonflow.transfer.read", { handle: packet.handle, offset: i }, signal);
        const next = decode(result.chunk);
        if (!next.length || next.length > bytes.length - i) throw new Error("主电脑返回了不完整的文件");
        bytes.set(next, i);
        i += next.length;
      }
      signal.throwIfAborted();
      const dataOut =
        config.responseType === "arraybuffer"
          ? bytes.buffer
          : config.responseType === "blob"
            ? new Blob([bytes], { type: packet.mime })
            : new TextDecoder().decode(bytes);
      const response = {
        data: dataOut,
        headers: { "content-type": packet.mime, "x-toonflow-file-revision": packet.revision, "x-toonflow-file-encoding": packet.encoding },
        status: packet.status,
        statusText: "",
        config,
      };
      if (packet.status < 200 || packet.status >= 300) throw new AxiosError("主电脑工作区请求失败", undefined, config, undefined, response);
      return response;
    } finally {
      if (!scope.signal.aborted) await Promise.allSettled(handles.map((handle) => invoke(peer, "toonflow.transfer.close", { handle }, scope.signal)));
    }
  };
  axios.defaults.adapter = adapter;
}
