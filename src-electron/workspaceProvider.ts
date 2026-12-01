import { randomUUID } from "node:crypto";
import path from "node:path";
import { mkdtemp, open, rm, type FileHandle } from "node:fs/promises";
import { openAsBlob } from "node:fs";
import type { NimiLocalAppIntegrationClient, NimiIntegrationProviderCall } from "@nimiplatform/sdk/app";
import { integrationId, workspaceOperations, chunkBytes, maxTransferBytes, type WorkspaceRequest } from "./workspaceContract.js";

const object = (properties: Record<string, object>, required: string[] = []) => ({
  type: "object",
  additionalProperties: false,
  properties,
  required,
});
const identifier = { type: "string", maxLength: 64, minLength: 1 };
const offset = { type: "integer", minimum: 0, maximum: maxTransferBytes };
const chunk = { type: "string", maxLength: (4 * chunkBytes) / 3 };
const reference = object({ handle: identifier }, ["handle"]);
const reply = object(
  {
    handle: identifier,
    size: offset,
    status: { type: "integer" },
    mime: { type: "string" },
    revision: { type: "string" },
    encoding: { type: "string" },
  },
  ["handle", "size", "status", "mime", "revision", "encoding"],
);
const args = object({
  params: { type: "object", maxProperties: 12, additionalProperties: { type: "string", maxLength: 4096 } },
  body: { type: "string", maxLength: 64000 },
  upload: identifier,
  binary: { type: "boolean" },
});
function operation(name: string, input: object, output: object, effect = "read") {
  return {
    name,
    displayName: name,
    description: name.replaceAll(".", " "),
    inputSchemaJson: JSON.stringify(input),
    outputSchemaJson: JSON.stringify(output),
    effect,
    supportsCancel: false,
    retryPolicy: "none",
  };
}

export function provideWorkspace(
  api: NimiLocalAppIntegrationClient,
  request: (input: Request) => Promise<Response>,
  temp: string,
  signal: AbortSignal,
) {
  const transfers = new Map<string, { owner: string; file: FileHandle; path: string; size: number; upload: boolean; lastUse: number }>();
  const root = mkdtemp(path.join(temp, "toonflow-transfer-"));
  let target = "",
    stopped = false;
  async function close(handle: string) {
    const row = transfers.get(handle);
    if (!row) return;
    transfers.delete(handle);
    await row.file.close();
    await rm(row.path, { force: true });
  }
  async function create(owner: string, upload: boolean) {
    const dir = await root;
    signal.throwIfAborted();
    if (transfers.size >= 32) throw new Error("TOONFLOW_TRANSFER_LIMIT");
    const handle = randomUUID(),
      filePath = path.join(dir, handle),
      file = await open(filePath, "wx+", 0o600);
    const row = { owner, file, path: filePath, size: 0, upload, lastUse: Date.now() };
    transfers.set(handle, row);
    if (stopped) {
      await close(handle);
      throw new Error("TOONFLOW_DISCONNECTED");
    }
    return { handle, row };
  }
  const timer = setInterval(() => {
    for (const [id, row] of transfers) if (Date.now() - row.lastUse > 300000) void close(id).catch(report);
  }, 60000);
  timer.unref();
  function report(cause: unknown) {
    if (!stopped) console.error("Toonflow companion:", cause instanceof Error ? cause.message : String(cause));
  }
  async function dispatch(call: NimiIntegrationProviderCall) {
    const owner = call.consumerRef;
    if (!owner) throw new Error("TOONFLOW_CONSUMER_REQUIRED");
    const data = JSON.parse(call.inputJson);
    const lookup = (handle: string) => {
      const row = transfers.get(handle);
      if (!row || row.owner !== owner) throw new Error("TOONFLOW_TRANSFER_UNKNOWN");
      row.lastUse = Date.now();
      return row;
    };
    if (call.operation === "toonflow.upload.begin") return { handle: (await create(owner, true)).handle };
    if (call.operation === "toonflow.transfer.close") {
      lookup(data.handle);
      await close(data.handle);
      return { closed: true };
    }
    if (call.operation === "toonflow.upload.append") {
      const row = lookup(data.handle),
        bytes = Buffer.from(data.chunk, "base64");
      if (
        !row.upload ||
        row.size !== data.offset ||
        !bytes.length ||
        bytes.length > chunkBytes ||
        row.size + bytes.length > maxTransferBytes ||
        bytes.toString("base64") !== data.chunk
      )
        throw new Error("TOONFLOW_CHUNK_INVALID");
      await row.file.writeFile(bytes);
      row.size += bytes.length;
      return { size: row.size };
    }
    if (call.operation === "toonflow.transfer.read") {
      const row = lookup(data.handle);
      if (row.upload || !Number.isSafeInteger(data.offset) || data.offset < 0 || data.offset > row.size) throw new Error("TOONFLOW_CHUNK_INVALID");
      const bytes = Buffer.alloc(Math.min(chunkBytes, row.size - data.offset));
      const n = await row.file.read(bytes, 0, bytes.length, data.offset);
      return { chunk: bytes.subarray(0, n.bytesRead).toString("base64") };
    }
    const route = workspaceOperations.find((op) => op[0] === call.operation);
    if (!route) throw new Error("TOONFLOW_OPERATION_UNKNOWN");
    const input = data as WorkspaceRequest,
      url = new URL(route[2], "http://toonflow.localhost");
    for (const [k, v] of Object.entries(input.params ?? {})) url.searchParams.set(k, v);
    let body: BodyInit | undefined = input.body;
    if (input.upload) {
      const file = lookup(input.upload);
      if (!file.upload || input.body !== undefined) throw new Error("TOONFLOW_CHUNK_INVALID");
      body = await openAsBlob(file.path);
    }
    const response = await request(
      new Request(url, {
        method: route[1],
        body,
        headers: {
          "x-toonflow-workspace": route[0] === "toonflow.nodes.list" ? "0" : "1",
          "content-type": input.binary ? "application/octet-stream" : "application/json",
        },
        signal,
      }),
    );
    const { handle, row } = await create(owner, false);
    try {
      const reader = response.body?.getReader();
      if (reader)
        try {
          for (;;) {
            signal.throwIfAborted();
            const { done, value } = await reader.read();
            if (done) break;
            if (row.size + value.byteLength > maxTransferBytes) throw new Error("TOONFLOW_TRANSFER_LIMIT");
            await row.file.writeFile(value);
            row.size += value.byteLength;
          }
        } finally {
          await reader.cancel();
        }
      return {
        handle,
        size: row.size,
        status: response.status,
        mime: response.headers.get("content-type") ?? "",
        revision: response.headers.get("x-toonflow-file-revision") ?? "",
        encoding: response.headers.get("x-toonflow-file-encoding") ?? "",
      };
    } catch (cause) {
      await close(handle);
      throw cause;
    }
  }
  const stop = () => {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    if (target) void api.unregisterProvider({ targetRef: target }).catch(() => {});
    void Promise.allSettled([...transfers.keys()].map(close))
      .then(async () => rm(await root, { force: true, recursive: true }))
      .catch(report);
  };
  signal.addEventListener("abort", stop, { once: true });
  void (async () => {
    const ops = [
      ...workspaceOperations.map(([name, method]) => operation(name, args, reply, method === "GET" ? "read" : "write")),
      operation("toonflow.upload.begin", object({}), reference, "write"),
      operation(
        "toonflow.upload.append",
        object({ handle: identifier, offset, chunk }, ["handle", "offset", "chunk"]),
        object({ size: offset }, ["size"]),
        "write",
      ),
      operation("toonflow.transfer.read", object({ handle: identifier, offset }, ["handle", "offset"]), object({ chunk }, ["chunk"])),
      operation("toonflow.transfer.close", reference, object({ closed: { type: "boolean" } }, ["closed"]), "write"),
    ];
    const result = await api.registerProvider({
      integrationId,
      displayName: "Toonflow Studio",
      operations: ops,
      skill: "Open and edit projects in this Toonflow workspace. File transfers are scoped to the approved consumer.",
    });
    target = result.targetRef;
    if (stopped) {
      await api.unregisterProvider({ targetRef: target });
      return;
    }
    while (!stopped) {
      const batch = await api.pollProvider({ waitMs: 25000 });
      if (stopped) break;
      for (const call of batch.calls) {
        try {
          const result = await dispatch(call);
          if (!stopped) await api.completeProvider({ callId: call.callId, resultJson: JSON.stringify(result), errorCode: "" });
        } catch (cause) {
          if (!stopped)
            await api.completeProvider({
              callId: call.callId,
              resultJson: "",
              errorCode: cause instanceof Error && /^TOONFLOW_[A-Z_]+$/.test(cause.message) ? cause.message : "TOONFLOW_WORKSPACE_FAILED",
            });
        }
      }
    }
  })().catch((cause) => {
    report(cause);
    stop();
  });
}
