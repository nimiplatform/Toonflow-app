import { extractNimiErrorFields } from "@nimiplatform/sdk";
import { currentScope } from "./nimiAi";
import type { NimiLocalAppScenarioJobSpec } from "@nimiplatform/sdk/app";
import type { ImageAnalysis } from "@toonflow/node-shared/mediaTools";

function imageFailure(stage: string, signal: AbortSignal, jobId?: string) {
  return (cause: unknown): never => {
    signal.throwIfAborted();
    const { message, reasonCode, traceId } = extractNimiErrorFields(cause);
    const detail = [...new Set([message || String(cause), reasonCode, jobId && `任务 ${jobId}`, traceId && `追踪 ${traceId}`].filter(Boolean))];
    throw new Error(`${stage}失败：${detail.join(" · ")}`, { cause });
  };
}

async function run(source: Blob, slotId: string, build: (artifactId: string) => NimiLocalAppScenarioJobSpec, signal: AbortSignal) {
  const scope = currentScope();
  const lifetime = AbortSignal.any([scope.signal, signal]);
  lifetime.throwIfAborted();
  const mimeType = source.type;
  if (mimeType !== "image/png" && mimeType !== "image/jpeg" && mimeType !== "image/webp") throw new Error("请选择 PNG、JPEG 或 WebP 图片");
  const bytes = new Uint8Array(await source.arrayBuffer());
  lifetime.throwIfAborted();
  const uploaded = await scope.client.ai.artifacts.uploadStream({ mimeType, body: bytes, signal: lifetime }).catch(imageFailure("上传图片", lifetime));
  lifetime.throwIfAborted();
  const jobs = scope.client.ai.scenarioJobs;
  const { job } = await jobs
    .submit(build(uploaded.artifactId), { clientSubmissionId: crypto.randomUUID(), selection: { slotId } })
    .catch(imageFailure("提交图片处理任务", lifetime));
  const cancel = () => {
    if (!scope.signal.aborted) void jobs.cancel(job.jobId, "User canceled image processing").catch(() => {});
  };
  signal.addEventListener("abort", cancel, { once: true });
  let stage = "读取图片处理状态";
  try {
    if (signal.aborted) cancel();
    lifetime.throwIfAborted();
    let { job: terminal } = await jobs.get(job.jobId);
    if (["queued", "submitted", "running"].includes(terminal.status)) {
      stage = "接收图片处理进度";
      const sub = await jobs.subscribe(job.jobId);
      const stop = () => {
        void sub.cancel().catch(() => {});
      };
      lifetime.addEventListener("abort", stop, { once: true });
      try {
        lifetime.throwIfAborted();
        for await (const event of sub) {
          lifetime.throwIfAborted();
          if (["completed", "failed", "canceled", "timeout"].includes(event.job.status)) break;
        }
      } finally {
        lifetime.removeEventListener("abort", stop);
        await sub.cancel();
      }
      stage = "读取图片处理结果";
      terminal = (await jobs.get(job.jobId)).job;
    }
    lifetime.throwIfAborted();
    if (terminal.status !== "completed") {
      stage = "处理图片";
      throw new Error(terminal.reasonDetail || terminal.reasonCode || "图片处理未完成");
    }
    return { scope, terminal, lifetime };
  } catch (cause) {
    return imageFailure(stage, lifetime, job.jobId)(cause);
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}

export const imageAnalysis: ImageAnalysis = {
  async ready(signal) {
    const scope = currentScope();
    const [handConfig, normalConfig] = await Promise.all([
      scope.client.aiConfig.get({ slotId: "hand-pose" }),
      scope.client.aiConfig.get({ slotId: "normal-map" }),
    ]);
    signal.throwIfAborted();
    scope.signal.throwIfAborted();
    return {
      handPose: handConfig.effectiveSelections.some((item) => item.capabilityContract === "vision.hand_landmarks" && item.state === "ready"),
      normalMap: normalConfig.effectiveSelections.some((item) => item.capabilityContract === "image.normal_map" && item.state === "ready"),
    };
  },
  async normalMap(source, convention, strength, signal) {
    const { scope, terminal, lifetime } = await run(
      source,
      "normal-map",
      (imageArtifactId) => ({ type: "image-normal-map", imageArtifactId, convention: convention === "directX" ? "directx" : "opengl", strength }),
      signal,
    );
    const artifact = terminal.artifacts[0];
    if (terminal.artifacts.length !== 1 || artifact?.mimeType !== "image/png") throw new Error("法线图任务没有交付 PNG");
    const result = await scope.client.ai.artifacts.read(artifact.artifactId).catch(imageFailure("读取法线图文件", lifetime, terminal.jobId));
    lifetime.throwIfAborted();
    return new Blob([new Uint8Array(result.bytes)], { type: "image/png" });
  },
  async handPose(source, signal) {
    const { terminal } = await run(source, "hand-pose", (imageArtifactId) => ({ type: "vision-hand-landmarks", imageArtifactId }), signal);
    if (!terminal.handLandmarks?.hands.length) throw new Error("未识别到清晰的手部，请选用手掌更大、遮挡较少的图片");
    return terminal.handLandmarks;
  },
};
