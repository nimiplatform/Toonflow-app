import { supportsAgentTools } from "../../../../src-electron/textToolSupport";
import type { NimiAppSession } from "@nimiplatform/kit/core/app-session";
import type {
  NimiLocalAppFunctionTool,
  NimiLocalAppTextMessage,
  NimiLocalAppTextOutputItem,
  NimiLocalAppTextPart,
  NimiLocalAppTextTurnItem,
} from "@nimiplatform/sdk/app";
import type { NodeAiRequest, NodeAiModel } from "@toonflow/nodes-scaffold/nodeAi";

export let nimiSession: NimiAppSession | undefined;
export function setNimiSession(session: NimiAppSession) {
  nimiSession = session;
}

export function currentScope() {
  const runtime = nimiSession?.getSnapshot().runtime;
  if (runtime?.status !== "connected") throw new Error("请先连接 Nimi 主电脑");
  return runtime.scope;
}

export async function listNimiTextModels(signal?: AbortSignal): Promise<NodeAiModel[]> {
  const scope = currentScope();
  const snapshot = await scope.client.aiConfig.get({ includeRecords: true });
  scope.signal.throwIfAborted();
  signal?.throwIfAborted();
  const models = await Promise.all(
    (snapshot.records ?? []).map(async (record): Promise<NodeAiModel> => {
      const details = record.configRef === snapshot.record?.configRef ? snapshot : await scope.client.aiConfig.get({ configRef: record.configRef });
      const selection = details.effectiveSelections.find((row) => row.capabilityContract === "text.generate");
      return {
        providerId: "nimi",
        providerLabel: "Nimi",
        modelId: record.configRef,
        label: record.name,
        protocol: "nimi",
        supportsAgentTools: supportsAgentTools(selection),
        contextWindow: selection?.contextWindowTokens,
      };
    }),
  );
  scope.signal.throwIfAborted();
  signal?.throwIfAborted();
  return models;
}

export async function generateNimiText(input: NodeAiRequest, instanceSignal: AbortSignal) {
  const scope = currentScope();
  const signal = AbortSignal.any([scope.signal, instanceSignal, ...(input.signal ? [input.signal] : [])]);
  signal.throwIfAborted();
  const config = await scope.client.aiConfig.get({ configRef: input.modelId });
  const tools = input.tools ?? [];
  const definitions: NimiLocalAppFunctionTool[] = tools.map((tool) => ({
    type: "function",
    name: tool.name,
    description: tool.description,
    inputSchema: tool.parameters as NimiLocalAppFunctionTool["inputSchema"],
  }));
  const messages: NimiLocalAppTextMessage[] = [];
  if (input.systemPrompt?.trim()) messages.push({ role: "system", text: input.systemPrompt });
  const parts: NimiLocalAppTextPart[] = [];
  for (const reference of input.references ?? []) {
    signal.throwIfAborted();
    if (reference.dataType === "STRING") {
      parts.push({ type: "text", text: reference.value });
      continue;
    }
    if (!input.directory) throw new Error("参考素材需要项目目录");
    const { default: useWorkspaceFiles } = await import("./workspaceFiles");
    const file = useWorkspaceFiles(input.directory);
    const { mimeType, url } = reference.value;
    if (reference.dataType === "FILE" && (mimeType.startsWith("text/") || mimeType === "application/json")) {
      parts.push({ type: "text", text: await file.readText(url, undefined, signal) });
      continue;
    }
    if (mimeType !== "image/png" && mimeType !== "image/jpeg" && mimeType !== "image/webp" && mimeType !== "image/gif" && mimeType !== "video/mp4")
      throw new Error("此格式无法作为当前模型的参考素材");
    const bytes = new Uint8Array(await file.read(url));
    signal.throwIfAborted();
    const artifact = await scope.client.ai.artifacts.upload({ mimeType, bytes });
    parts.push({ type: "artifact-ref", artifactId: artifact.artifactId, mediaType: mimeType, displayName: url.split("/").pop() });
  }
  messages.push({ role: "user", text: input.prompt, ...(parts.length ? { parts: [{ type: "text", text: input.prompt }, ...parts], text: "" } : {}) });
  for (let turn = 0; turn < 40; turn++) {
    signal.throwIfAborted();
    const subscription = await scope.client.ai.text.streamTurn({
      configuration: { configRef: input.modelId, expectedRevision: config.revision },
      messages,
      tools: definitions,
    });
    const stop = () => {
      void subscription.cancel().catch(() => {});
    };
    signal.addEventListener("abort", stop, { once: true });
    const outputs = new Map<number, NimiLocalAppTextOutputItem>();
    let terminal = "";
    try {
      if (signal.aborted) {
        stop();
        signal.throwIfAborted();
      }
      for await (const event of subscription) {
        signal.throwIfAborted();
        if (event.type === "failed") throw new Error([event.reasonCode, event.actionHint].filter(Boolean).join(" · "));
        if (event.type === "completed") {
          terminal = event.finishReason;
          break;
        }
        if (event.type === "reasoning-continuity") outputs.set(event.itemIndex, { type: "reasoning-continuity", carrier: event.carrier });
        else if (event.type === "tool-call") outputs.set(event.itemIndex, { type: "tool-call", toolCall: event.toolCall });
        else {
          const type = event.type === "delta" ? "text" : "reasoning-summary";
          const prev = outputs.get(event.itemIndex);
          const text = (prev?.type === type ? prev.text : "") + event.text;
          outputs.set(event.itemIndex, { type, text });
          input.onEvent?.({ type: type === "text" ? "text" : "reasoning", delta: event.text });
        }
      }
    } finally {
      signal.removeEventListener("abort", stop);
      await subscription.cancel();
    }
    signal.throwIfAborted();
    if (!terminal || terminal === "content-filter" || (terminal === "length" && tools.length)) throw new Error("本轮模型输出未完整结束");
    const ordered = [...outputs.entries()].sort(([a], [b]) => a - b).map(([, item]) => item);
    const calls = ordered.filter((item) => item.type === "tool-call");
    if (!calls.length) {
      if (terminal === "tool-calls") throw new Error("缺少模型请求的工具调用");
      return {
        text: ordered
          .filter((item) => item.type === "text")
          .map((item) => item.text)
          .join(""),
        reasoning: ordered
          .filter((item) => item.type === "reasoning-summary")
          .map((item) => item.text)
          .join(""),
      };
    }
    if (terminal !== "tool-calls") throw new Error("工具调用尚未完成");
    const items: NimiLocalAppTextTurnItem[] = ordered.map((output) => ({ type: "output", output }));
    for (const { toolCall } of calls) {
      signal.throwIfAborted();
      const tool = tools.find((item) => item.name === toolCall.name);
      const args = toolCall.arguments;
      if (!tool || !args || Array.isArray(args) || typeof args !== "object") throw new Error("模型请求的工具或参数无效");
      input.onEvent?.({ type: "toolStart", id: toolCall.id, name: tool.name, args });
      let result,
        isError = false;
      try {
        result = JSON.parse(JSON.stringify((await tool.execute(args as Record<string, unknown>, signal)) ?? null));
      } catch (cause) {
        signal.throwIfAborted();
        result = cause instanceof Error ? cause.message : String(cause);
        isError = true;
      }
      signal.throwIfAborted();
      items.push({ type: "tool-result", toolResult: { toolCallId: toolCall.id, toolName: tool.name, result, isError } });
      input.onEvent?.({ type: "toolEnd", id: toolCall.id, name: tool.name, result, isError });
    }
    messages.push({ role: "assistant", text: "", turnItems: items });
  }
  throw new Error("AI 已达到 40 轮调用上限，请缩小任务后重试");
}
