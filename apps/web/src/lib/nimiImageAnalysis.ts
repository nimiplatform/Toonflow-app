import { currentScope } from "./nimiAi";
import type { NimiLocalAppScenarioJobSpec } from "@nimiplatform/sdk/app";
import type { ImageAnalysis } from "@toonflow/node-shared/mediaTools";

async function run(source: Blob, build: (artifactId: string) => NimiLocalAppScenarioJobSpec, signal: AbortSignal) {
  const scope = currentScope();
  const lifetime = AbortSignal.any([scope.signal, signal]);
  lifetime.throwIfAborted();
  const mimeType = source.type;
  if (mimeType !== "image/png" && mimeType !== "image/jpeg" && mimeType !== "image/webp") throw new Error("请选择 PNG、JPEG 或 WebP 图片");
  const bytes = new Uint8Array(await source.arrayBuffer());
  lifetime.throwIfAborted();
  const uploaded = await scope.client.ai.artifacts.upload({ mimeType, bytes });
  lifetime.throwIfAborted();
  const jobs = scope.client.ai.scenarioJobs;
  const { job } = await jobs.submit(build(uploaded.artifactId), { clientSubmissionId: crypto.randomUUID() });
  const cancel = () => {
    if (!scope.signal.aborted) void jobs.cancel(job.jobId, "User canceled image processing").catch(() => {});
  };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    if (signal.aborted) cancel();
    lifetime.throwIfAborted();
    let { job: terminal } = await jobs.get(job.jobId);
    if (["queued", "submitted", "running"].includes(terminal.status)) {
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
      terminal = (await jobs.get(job.jobId)).job;
    }
    lifetime.throwIfAborted();
    if (terminal.status !== "completed") throw new Error(terminal.reasonDetail || terminal.reasonCode || "图片处理未完成");
    return { scope, terminal, lifetime };
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}

export const imageAnalysis: ImageAnalysis = {
  async ready(signal) {
    const scope = currentScope();
    const config = await scope.client.aiConfig.get();
    signal.throwIfAborted();
    scope.signal.throwIfAborted();
    const ready = new Set(config.effectiveSelections.filter((item) => item.state === "ready").map((item) => item.capabilityContract));
    return { handPose: ready.has("vision.hand_landmarks"), normalMap: ready.has("image.normal_map") };
  },
  async normalMap(source, convention, strength, signal) {
    const { scope, terminal, lifetime } = await run(
      source,
      (imageArtifactId) => ({ type: "image-normal-map", imageArtifactId, convention: convention === "directX" ? "directx" : "opengl", strength }),
      signal,
    );
    const artifact = terminal.artifacts[0];
    if (terminal.artifacts.length !== 1 || artifact?.mimeType !== "image/png") throw new Error("法线图任务没有交付 PNG");
    const result = await scope.client.ai.artifacts.read(artifact.artifactId);
    lifetime.throwIfAborted();
    return new Blob([new Uint8Array(result.bytes)], { type: "image/png" });
  },
  async handPose(source, signal) {
    const { terminal } = await run(source, (imageArtifactId) => ({ type: "vision-hand-landmarks", imageArtifactId }), signal);
    if (!terminal.handLandmarks?.hands.length) throw new Error("未识别到清晰的手部，请选用手掌更大、遮挡较少的图片");
    return terminal.handLandmarks;
  },
};
