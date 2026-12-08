import { randomUUID } from "node:crypto";
import {
  createAssistantMessageEventStream,
  InMemoryCredentialStore,
  type AssistantMessage,
  type Context,
  type Model,
  type Provider,
  type ToolCall,
} from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type {
  NimiLocalAppFunctionTool,
  NimiLocalAppTextMessage,
  NimiLocalAppTextOutputItem,
  NimiLocalAppTextTurnItem,
  NimiLocalAppTextTurnEvent,
  NimiLocalAppTextPart,
} from "@nimiplatform/sdk/app";
import type { ThinkingLevel } from "@/lib/modelReasoning";

type TextConfig = { name: string; id: string; revision: string; supportsAgentTools: boolean; contextWindow?: number };
type Pending = { accept: (value: unknown) => void; fail: (cause: unknown) => void; event?: (value: NimiLocalAppTextTurnEvent) => void };
const pending = new Map<string, Pending>();
let listening = false;
function callHost<T>(request: object, signal?: AbortSignal, event?: Pending["event"]): Promise<T> {
  signal?.throwIfAborted();
  if (!process.send || !process.connected) throw new Error("Nimi 工作区连接已结束");
  if (!listening) {
    listening = true;
    process.on("message", (raw: unknown) => {
      const m = raw as { kind: string; id: string; event?: NimiLocalAppTextTurnEvent; error?: string; result?: unknown };
      if (m?.kind !== "modelReply") return;
      const call = pending.get(m.id);
      if (!call) return;
      if (m.event) {
        try {
          call.event?.(m.event);
        } catch (cause) {
          call.fail(cause);
        }
      } else if (m.error) call.fail(new Error(m.error));
      else call.accept(m.result);
    });
    process.once("disconnect", () => {
      for (const call of pending.values()) call.fail(new Error("Nimi 工作区已关闭"));
      pending.clear();
    });
  }
  const id = randomUUID();
  const cancel = () => {
    if (process.connected) process.send?.({ kind: "cancel", id });
    pending.get(id)?.fail(signal?.reason);
  };
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { accept: (value) => resolve(value as T), fail: reject, event });
    signal?.addEventListener("abort", cancel, { once: true });
    process.send!({ ...request, id }, (error: Error | null) => {
      if (error) reject(error);
    });
  }).finally(() => {
    signal?.removeEventListener("abort", cancel);
    pending.delete(id);
  });
}

export function getNimiConfig(providerId: string, modelId: string, thinking?: ThinkingLevel) {
  if (providerId !== "nimi" || (thinking && thinking !== "off")) throw new Error("请在 Toonflow 中选择 Nimi 模型配置");
  const slotId = modelId && /^[a-z][a-z0-9_-]{0,31}$/u.test(modelId) ? modelId : "main";
  return callHost<TextConfig>({ kind: "config", slotId });
}

async function replay(context: Context, signal?: AbortSignal) {
  const messages: NimiLocalAppTextMessage[] = [];
  if (context.systemPrompt) messages.push({ role: "system", text: context.systemPrompt });
  let previous: NimiLocalAppTextTurnItem[] | undefined;
  for (const msg of context.messages) {
    signal?.throwIfAborted();
    if (msg.role === "user") {
      previous = undefined;
      if (typeof msg.content === "string") {
        messages.push({ role: "user", text: msg.content });
        continue;
      }
      const parts: NimiLocalAppTextPart[] = [];
      for (const part of msg.content) {
        if (part.type === "text") {
          parts.push({ type: "text", text: part.text });
          continue;
        }
        const mime = part.mimeType;
        if (mime !== "image/png" && mime !== "image/jpeg" && mime !== "image/webp" && mime !== "image/gif")
          throw new Error("当前模型不支持此图片格式");
        const artifactId = await callHost<string>({ kind: "image", data: part.data, mimeType: mime }, signal);
        parts.push({ type: "artifact-ref", artifactId, mediaType: mime });
      }
      messages.push({ role: "user", text: "", parts });
      continue;
    }
    if (msg.role === "toolResult") {
      if (!previous) throw new Error("工具结果缺少原始模型调用");
      if (msg.content.some((p) => p.type !== "text")) throw new Error("当前工具返回了不支持的非文本结果");
      previous.push({
        type: "tool-result",
        toolResult: {
          toolCallId: msg.toolCallId,
          toolName: msg.toolName,
          isError: msg.isError,
          result: msg.content.map((p) => ("text" in p ? p.text : "")).join("\n"),
        },
      });
      continue;
    }
    if (msg.stopReason === "aborted" || msg.stopReason === "error") continue;
    const saved = (msg as AssistantMessage & { nimiOutputs?: NimiLocalAppTextOutputItem[] }).nimiOutputs;
    const output: NimiLocalAppTextOutputItem[] =
      saved ??
      msg.content.flatMap((p): NimiLocalAppTextOutputItem[] => {
        if (p.type === "text") return [{ type: "text", text: p.text }];
        if (p.type === "toolCall")
          return [{ type: "tool-call", toolCall: { id: p.id, name: p.name, arguments: JSON.parse(JSON.stringify(p.arguments)) } }];
        return p.thinking ? [{ type: "reasoning-summary", text: p.thinking }] : [];
      });
    previous = output.map((value) => ({ type: "output", output: value }));
    if (previous.length) messages.push({ role: "assistant", text: "", turnItems: previous });
  }
  return messages;
}

export async function createNimiAgentModel(providerId: string, modelId: string, thinking?: ThinkingLevel) {
  const config = await getNimiConfig(providerId, modelId, thinking);
  if (!config.contextWindow) throw new Error("所选模型没有提供可用于 Agent 的上下文长度");
  const model: Model<"nimi"> = {
    id: config.id,
    name: config.name,
    provider: "nimi",
    api: "nimi",
    baseUrl: "",
    input: ["text", "image"],
    reasoning: false,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: config.contextWindow,
    maxTokens: config.contextWindow,
  };
  const stream: Provider["streamSimple"] = (_model, context, options) => {
    const output = createAssistantMessageEventStream();
    const message: AssistantMessage & { nimiOutputs?: NimiLocalAppTextOutputItem[] } = {
      role: "assistant",
      api: "nimi",
      provider: "nimi",
      model: model.id,
      content: [],
      timestamp: Date.now(),
      stopReason: "pending",
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { ...model.cost, total: 0 } },
    };
    void (async () => {
      const messages = await replay(context, options?.signal);
      const tools: NimiLocalAppFunctionTool[] = (context.tools ?? []).map((t) => ({
        type: "function",
        name: t.name,
        description: t.description,
        inputSchema: t.parameters as NimiLocalAppFunctionTool["inputSchema"],
      }));
      if (tools.length > 64) throw new Error(`当前会话启用了 ${tools.length} 个工具，单轮最多 64 个，请在工具设置中缩小选择。`);
      const outputs = new Map<number, NimiLocalAppTextOutputItem>();
      const indices = new Map<number, number>();
      output.push({ type: "start", partial: message });
      let done = false;
      await callHost(
        { kind: "turn", input: { selection: { slotId: model.id || "main", expectedRevision: config.revision }, messages, tools } },
        options?.signal,
        (event) => {
          if (event.type === "failed")
            throw new Error(
              `${event.reasonCode} · ${event.actionHint} · 本轮 ${tools.length} 个工具，${messages.length} 条消息，模型上下文 ${model.contextWindow} tokens`,
            );
          if (event.type === "completed") {
            if (event.finishReason === "content-filter") throw new Error("模型未交付内容");
            message.stopReason = event.finishReason === "tool-calls" ? "toolUse" : event.finishReason;
            if (event.usage) {
              message.usage.input = event.usage.promptTokens ?? 0;
              message.usage.output = event.usage.completionTokens ?? 0;
              message.usage.cacheRead = event.usage.cachedInputTokens ?? 0;
              message.usage.totalTokens = event.usage.totalTokens ?? message.usage.input + message.usage.output;
            }
            message.nimiOutputs = [...outputs.entries()].sort(([a], [b]) => a - b).map(([, item]) => item);
            done = true;
            return;
          }
          if (event.type === "reasoning-continuity") {
            outputs.set(event.itemIndex, { type: "reasoning-continuity", carrier: event.carrier });
            return;
          }
          if (event.type === "tool-call") {
            const t = event.toolCall;
            if (!t.arguments || typeof t.arguments !== "object" || Array.isArray(t.arguments)) throw new Error("工具参数无效");
            const part: ToolCall = { type: "toolCall", id: t.id, name: t.name, arguments: t.arguments as Record<string, unknown> };
            const index = message.content.push(part) - 1;
            outputs.set(event.itemIndex, { type: "tool-call", toolCall: t });
            output.push({ type: "toolcall_end", contentIndex: index, toolCall: part, partial: message });
            return;
          }
          const text = event.type === "delta",
            tag = text ? "text" : "reasoning-summary";
          const old = outputs.get(event.itemIndex);
          outputs.set(event.itemIndex, { type: tag, text: (old?.type === tag ? old.text : "") + event.text });
          let i = indices.get(event.itemIndex);
          if (i === undefined) {
            i = message.content.push(text ? { type: "text", text: "" } : { type: "thinking", thinking: "" }) - 1;
            indices.set(event.itemIndex, i);
            output.push({ type: text ? "text_start" : "thinking_start", contentIndex: i, partial: message });
          }
          const item = message.content[i]!;
          if (item.type === "text") item.text += event.text;
          else if (item.type === "thinking") item.thinking += event.text;
          output.push({ type: text ? "text_delta" : "thinking_delta", contentIndex: i, delta: event.text, partial: message });
        },
      );
      if (!done) throw new Error("模型未返回完整终态");
      output.push({ type: "done", reason: message.stopReason as "stop" | "length" | "toolUse", message });
      output.end();
    })().catch((cause) => {
      const reason = options?.signal?.aborted ? "aborted" : "error";
      message.stopReason = reason;
      message.errorMessage = cause instanceof Error ? cause.message : String(cause);
      output.push({ type: "error", reason, error: message });
      output.end();
    });
    return output;
  };
  const runtime = await ModelRuntime.create({ credentials: new InMemoryCredentialStore(), modelsPath: null, refreshOnCreate: false });
  runtime.registerNativeProvider({
    id: "nimi",
    name: "Nimi",
    getModels: () => [model],
    stream: (m, c, o) => stream(m, c, { signal: o?.signal }),
    streamSimple: stream,
    auth: {
      apiKey: {
        name: "Nimi",
        resolve: async ({ signal }) => {
          await callHost({ kind: "config", slotId: model.id || "main" }, signal);
          return { auth: {}, source: "Nimi app session" };
        },
      },
    },
  });
  return { runtime, runtimeModel: model, supportsAgentTools: config.supportsAgentTools, provider: undefined, effectiveThinkingLevel: "off" as const };
}
