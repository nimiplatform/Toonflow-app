import { shallowRef } from "vue";
import { selectionContextWindowTokens, supportsAgentTools, textSlotId } from "../../../../src-electron/textToolSupport";
import type { NimiAppScope, NimiShellElement } from "@nimiplatform/app-shell";
import type { NimiAIConfigEffectiveSelection } from "@nimiplatform/sdk/ai";
import type {
  NimiLocalAppFunctionTool,
  NimiLocalAppTextMessage,
  NimiLocalAppTextOutputItem,
  NimiLocalAppTextPart,
  NimiLocalAppTextTurnItem,
} from "@nimiplatform/sdk/app";
import type { NodeAiRequest, NodeAiModel } from "@toonflow/nodes-scaffold/nodeAi";

export const modelSlots = { text: textSlotId, image: "image", video: "video", audio: "voice", handPose: "hand-pose", normalMap: "normal-map" } as const;

export const nimiRuntimeOnline = shallowRef(true);
export let nimiShell: NimiShellElement | undefined;
export let isRemoteNimiCarrier = false;

export function setNimiShell(shell: NimiShellElement, remote: boolean) {
  nimiShell = shell;
  isRemoteNimiCarrier = remote;
}

export function isNimiActive(): boolean {
  return nimiShell !== undefined;
}

export function currentScope(): NimiAppScope {
  const scope = nimiShell?.scope;
  if (!scope || scope.signal.aborted) throw new Error("请先连接 Nimi 主电脑");
  return scope;
}

export function labelForSelection(selection: NimiAIConfigEffectiveSelection | undefined, fallback: string): string {
  const resource = selection?.resource;
  if (!resource) return fallback;
  if (resource.oneofKind === "local") return resource.local.label || fallback;
  if (resource.oneofKind === "cloud") return resource.cloud.target.label || resource.cloud.target.target.modelId || fallback;
  if (resource.oneofKind === "external") return resource.external.target.displayName || resource.external.target.modelName || fallback;
  return fallback;
}

export async function listNimiTextModels(signal?: AbortSignal): Promise<NodeAiModel[]> {
  if (!nimiRuntimeOnline.value) return [];
  const scope = currentScope();
  const snapshot = await scope.client.aiConfig.get({ slotId: modelSlots.text });
  scope.signal.throwIfAborted();
  signal?.throwIfAborted();
  const selection = snapshot.effectiveSelections.find((row) => row.capabilityContract === "text.generate");
  if (selection?.state !== "ready") return [];
  return [
    {
      providerId: "nimi",
      providerLabel: "Nimi",
      modelId: modelSlots.text,
      label: labelForSelection(selection, "Script & Storyboard"),
      protocol: "nimi",
      supportsAgentTools: supportsAgentTools(selection),
      contextWindow: selectionContextWindowTokens(selection),
    },
  ];
}

function nodeText(items: readonly NimiLocalAppTextOutputItem[]) {
  return {
    text: items.filter(item => item.type === "text").map(item => item.text).join(""),
    reasoning: items.filter(item => item.type === "reasoning-summary").map(item => item.text).join(""),
  };
}

export async function generateNimiText(input: NodeAiRequest, instanceSignal: AbortSignal) {
  const scope = currentScope();
  const signal = AbortSignal.any([scope.signal, instanceSignal, ...(input.signal ? [input.signal] : [])]);
  signal.throwIfAborted();
  const slotId = modelSlots.text;
  if (input.providerId !== "nimi" || input.modelId !== slotId) throw new Error("请重新选择文本模型");
  const config = await scope.client.aiConfig.get({ slotId });
  signal.throwIfAborted();
  if (!config.effectiveSelections.some(item => item.capabilityContract === "text.generate" && item.state === "ready")) throw new Error("请先在 Nimi 配置可用的文本模型");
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
    const artifact = await scope.client.ai.artifacts.uploadStream({ mimeType, body: bytes, signal });
    parts.push({ type: "artifact-ref", artifactId: artifact.artifactId, mediaType: mimeType, displayName: url.split("/").pop() });
  }
  messages.push({ role: "user", text: input.prompt, ...(parts.length ? { parts: [{ type: "text", text: input.prompt }, ...parts], text: "" } : {}) });
  const selection = config.record ? { slotId, expectedRevision: config.revision } : { slotId };
  if (!tools.length) {
    // 画布节点一次写入完整正文。需要工具的交互继续逐轮处理事件。
    const { output } = await scope.client.ai.scenario.execute({ type: "text-generate", messages }, { selection, signal });
    signal.throwIfAborted();
    if (output.type !== "text-generate" || output.finishReason !== "stop") throw new Error("模型未返回完整的正文");
    return nodeText(output.items);
  }
  for (let turn = 0; turn < 40; turn++) {
    signal.throwIfAborted();
    const subscription = await scope.client.ai.text.streamTurn({
      selection,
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
    if (!terminal || terminal === "content-filter" || terminal === "length") throw new Error("本轮模型输出未完整结束");
    const ordered = [...outputs.entries()].sort(([a], [b]) => a - b).map(([, item]) => item);
    const calls = ordered.filter((item) => item.type === "tool-call");
    if (!calls.length) {
      if (terminal === "tool-calls") throw new Error("缺少模型请求的工具调用");
      return nodeText(ordered);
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
