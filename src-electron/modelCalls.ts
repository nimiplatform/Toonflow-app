import { selectionContextWindowTokens, supportsAgentTools, textSlotId } from "./textToolSupport.js";
import type { ChildProcess } from "node:child_process";
import type { NimiElectronAppBusinessServices } from "@nimiplatform/kit/shell/electron/main";
import type { NimiLocalAppTextTurnInput } from "@nimiplatform/sdk/app";

type Call =
  | { kind: "config"; id: string; modelId: string }
  | { kind: "image"; id: string; mimeType: "image/png" | "image/jpeg" | "image/gif" | "image/webp"; data: string }
  | { kind: "turn"; id: string; input: NimiLocalAppTextTurnInput }
  | { kind: "cancel"; id: string };

export function bindModelCalls(child: ChildProcess, services: NimiElectronAppBusinessServices, lifetime: AbortSignal) {
  const active = new Map<string, AbortController>();
  child.on("message", (message) => {
    const call = message as Call;
    if (!call || !["config", "image", "turn", "cancel"].includes(call.kind) || typeof call.id !== "string") return;
    if (call.kind === "cancel") {
      active.get(call.id)?.abort();
      return;
    }
    if (active.has(call.id)) return;
    const ctl = new AbortController();
    active.set(call.id, ctl);
    const signal = AbortSignal.any([lifetime, ctl.signal]);
    const reply = (value: object) => {
      if (child.connected && !signal.aborted) child.send({ kind: "modelReply", id: call.id, ...value });
    };
    void (async () => {
      signal.throwIfAborted();
      if (call.kind === "config") {
        if (call.modelId !== textSlotId) throw new Error("请重新选择文本模型");
        const snap = await services.aiConfig.get({ slotId: textSlotId });
        const selection = snap.effectiveSelections.find((row) => row.capabilityContract === "text.generate");
        if (selection?.state !== "ready") throw new Error("请先在 Nimi 配置可用的文本模型");
        const modelName =
          selection.resource?.oneofKind === "local"
            ? selection.resource.local.label || "Local Model"
            : selection.resource?.oneofKind === "cloud"
              ? selection.resource.cloud.target.label || selection.resource.cloud.target.target.modelId || "Cloud Model"
              : selection.resource?.oneofKind === "external"
                ? selection.resource.external.target.displayName || selection.resource.external.target.modelName || "External Model"
                : "Nimi Model";
        return {
          name: modelName,
          id: textSlotId,
          ...(snap.record ? { revision: snap.revision } : {}),
          supportsAgentTools: supportsAgentTools(selection),
          contextWindow: selectionContextWindowTokens(selection),
        };
      }
      if (call.kind === "image") {
        if (typeof call.data !== "string" || call.data.length > 4 * Math.ceil((32 << 20) / 3)) throw new Error("图片超过输入上限");
        const { artifactId } = await services.ai.artifacts.uploadStream({ body: Buffer.from(call.data, "base64"), mimeType: call.mimeType, signal });
        return artifactId;
      }
      if (call.input.selection?.slotId !== textSlotId) throw new Error("请重新选择文本模型");
      const subscription = await services.ai.text.streamTurn(call.input).catch((cause: unknown) => {
        const reason = cause instanceof Error ? cause.message : String(cause);
        throw new Error(reason + " · 工具 " + (call.input.tools?.length ?? 0) + "/64 · 消息 " + call.input.messages.length);
      });
      const cancel = () => {
        void subscription.cancel().catch(() => {});
      };
      signal.addEventListener("abort", cancel, { once: true });
      try {
        signal.throwIfAborted();
        for await (const event of subscription) {
          signal.throwIfAborted();
          reply({ event });
          if (event.type === "failed" || event.type === "completed") return null;
        }
        throw new Error("模型流未返回终态");
      } finally {
        signal.removeEventListener("abort", cancel);
        await subscription.cancel();
      }
    })()
      .then(
        (result) => reply({ result }),
        (error) => reply({ error: error instanceof Error ? error.message : String(error) }),
      )
      .finally(() => active.delete(call.id));
  });
}
