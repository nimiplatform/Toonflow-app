import axios from "axios";
import type { NimiAppScope } from "@nimiplatform/app-shell";
import { createNimiLocalAppRuntimeScenarioJobClient, type NimiLocalAppScenarioJob, type NimiLocalAppScenarioJobSpec } from "@nimiplatform/sdk/app";
import type { NimiMediaInputItem } from "@nimiplatform/sdk/ai";
import { observeNimiRuntimeScenarioJob } from "@nimiplatform/sdk/runtime";
import { ScenarioType } from "@nimiplatform/sdk/runtime/generated";
import type { NodeImageRequest, NodeVideoRequest, NodeAudioRequest, NodeMediaModel, NodeMediaTaskOptions } from "@toonflow/nodes-scaffold/nodeAi";
import { currentScope, labelForSelection } from "./nimiAi";
import useWorkspaceFiles from "./workspaceFiles";

type Medium = "image" | "video" | "audio";
type Input = NodeImageRequest | NodeVideoRequest | NodeAudioRequest;
type Task = { directory: string; outputDirectory: string; medium: Medium; nodeId?: string; canvasPath?: string };
const contracts = { image: "image.generate", video: "video.generate", audio: "audio.synthesize" } as const;
const slots = { image: "image", video: "video", audio: "voice" } as const;
const fallbacks = { image: "Image Generation", video: "Video Generation", audio: "Voiceover Speech" } as const;

export async function listMedia(signal?: AbortSignal) {
  const scope = currentScope();
  const entries = await Promise.all(
    (Object.keys(contracts) as Medium[]).map(async (type): Promise<NodeMediaModel | undefined> => {
      const slotId = slots[type];
      const details = await scope.client.aiConfig.get({ slotId });
      const selected = details.effectiveSelections.find((s) => s.capabilityContract === contracts[type]);
      if (selected?.state !== "ready") return undefined;
      const model: NodeMediaModel = {
        type,
        providerId: "nimi",
        providerLabel: "Nimi",
        modelId: slotId,
        label: labelForSelection(selected, fallbacks[type]),
      };
      if (type === "image" && selected.resource?.oneofKind === "local") model.imageSizes = ["1K", "2K", "4K"];
      if (type === "video") model.mode = ["text", "singleImage", "startEndRequired", ["imageReference:1", "videoReference:1", "audioReference:1"]];
      return model;
    }),
  );
  scope.signal.throwIfAborted();
  signal?.throwIfAborted();
  return entries.filter((item): item is NodeMediaModel => item !== undefined);
}

function key(id: string) {
  return `toonflow/media/${id}.json`;
}

async function upload(scope: NimiAppScope, directory: string, ref: { path: string; mimeType: string }, signal: AbortSignal) {
  const mime = ref.mimeType;
  if (
    mime !== "image/png" &&
    mime !== "image/jpeg" &&
    mime !== "image/webp" &&
    mime !== "image/gif" &&
    mime !== "video/mp4" &&
    mime !== "audio/mpeg" &&
    mime !== "audio/wav" &&
    mime !== "audio/flac"
  )
    throw new Error("参考素材格式不受支持");
  const bytes = new Uint8Array(await useWorkspaceFiles(directory).read(ref.path));
  signal.throwIfAborted();
  return (await scope.client.ai.artifacts.uploadStream({ mimeType: mime, body: bytes, signal })).artifactId;
}

function resolveSlotId(medium: Medium, rawModelId?: string): string {
  if (rawModelId && /^[a-z][a-z0-9_-]{0,31}$/u.test(rawModelId)) return rawModelId;
  return slots[medium];
}

async function specFor(scope: NimiAppScope, medium: Medium, input: Input, signal: AbortSignal): Promise<NimiLocalAppScenarioJobSpec> {
  if (input.other && Object.keys(input.other).length) throw new Error("此模型配置包含无法传给 Nimi 的供应商参数");
  if (medium === "image") {
    const value = input as NodeImageRequest;
    const references = value.images ?? [];
    if (references.length > 14) throw new Error("一次生成最多可提交 14 张参考图像");
    const referenceIds: string[] = [];
    for (const reference of references) {
      referenceIds.push(await upload(scope, value.directory, reference, signal));
    }
    const config = await scope.client.aiConfig.get({ slotId: resolveSlotId("image", value.modelId) });
    const selected = config.effectiveSelections.find((slot) => slot.capabilityContract === "image.generate");
    let size = value.size ?? "",
      aspectRatio = value.ratio ?? "";
    if (selected?.resource?.oneofKind === "local" && size && aspectRatio) {
      const tier = /^(1|2|4)K$/.exec(size);
      const ratio = /^(\d+):(\d+)$/.exec(aspectRatio);
      if (!tier || !ratio || !Number(ratio[1]) || !Number(ratio[2])) throw new Error("请选择有效的图片长宽比和分辨率");
      const longEdge = Number(tier[1]) * 1024;
      const r = Number(ratio[1]) / Number(ratio[2]);
      const align = (n: number) => Math.round(n / 8) * 8;
      size = r >= 1 ? longEdge + "x" + align(longEdge / r) : align(longEdge * r) + "x" + longEdge;
      aspectRatio = "";
    }
    const inputs: NimiMediaInputItem[] = referenceIds.map((artifactId) => ({
      role: "reference",
      mediaKind: "image",
      ref: { artifactId },
    }));
    return {
      type: "image-generate",
      prompt: value.prompt,
      negativePrompt: "",
      size,
      aspectRatio,
      quality: "",
      style: "",
      ...(inputs.length > 0 ? { inputs } : {}),
    };
  }
  if (medium === "audio") {
    const value = input as NodeAudioRequest;
    if (value.images?.length || value.audios?.length) throw new Error("请选择可描述参考音频用途的语音配置");
    return {
      type: "speech-synthesize",
      text: value.prompt,
      language: value.language ?? "",
      audioFormat: value.format ?? "",
      ...(value.sampleRate !== undefined ? { sampleRateHz: value.sampleRate } : {}),
      ...(value.speed !== undefined ? { speed: value.speed } : {}),
      ...(value.volume !== undefined ? { volume: value.volume } : {}),
      ...(value.pitch !== undefined ? { pitch: value.pitch } : {}),
      emotion: "",
      voiceRef: value.voice ? { type: "preset", id: value.voice } : null,
      voiceRenderHints: null,
      timingMode: "none",
    };
  }
  const value = input as NodeVideoRequest;
  const inputs: NimiMediaInputItem[] = [];
  const append = async (
    role: NimiMediaInputItem["role"],
    mediaKind: NimiMediaInputItem["mediaKind"],
    ref?: { path: string; mimeType: string },
  ) => {
    if (!ref) throw new Error("镜头缺少提示词所引用的素材");
    inputs.push({ role, mediaKind, ref: { artifactId: await upload(scope, value.directory, ref, signal) } });
  };
  if (value.referenceOrder?.length) {
    for (const ref of value.referenceOrder) {
      switch (ref.type) {
        case "text":
          break;
        case "firstFrame":
          await append("first_frame", "image", value.firstFrame);
          break;
        case "lastFrame":
          await append("last_frame", "image", value.lastFrame);
          break;
        case "image":
          await append("reference", "image", value.images?.[ref.index]);
          break;
        case "video":
          await append("reference", "video", value.videos?.[ref.index]);
          break;
        case "audio":
          await append("reference", "audio", value.audios?.[ref.index]);
          break;
      }
    }
  } else {
    if (value.firstFrame) await append("first_frame", "image", value.firstFrame);
    if (value.lastFrame) await append("last_frame", "image", value.lastFrame);
    for (const ref of value.images ?? []) await append("reference", "image", ref);
    for (const ref of value.videos ?? []) await append("reference", "video", ref);
    for (const ref of value.audios ?? []) await append("reference", "audio", ref);
  }
  return {
    type: "video-generate",
    prompt: value.prompt,
    negativePrompt: "",
    inputs,
    mode: value.lastFrame && value.firstFrame ? "i2v-first-last" : value.firstFrame ? "i2v-first-frame" : inputs.length ? "i2v-reference" : "t2v",
    options: {
      resolution: value.resolution ?? "",
      ratio: value.ratio ?? "",
      ...(value.duration !== undefined ? { durationSeconds: value.duration } : {}),
      ...(value.generateAudio !== undefined ? { generateAudio: value.generateAudio } : {}),
    },
  };
}

export async function generateMedia<T extends Medium>(medium: T, input: Input, wait: AbortSignal, options: NodeMediaTaskOptions) {
  const scope = currentScope();
  const signal = AbortSignal.any([wait, scope.signal]);
  const id = options.taskId ?? crypto.randomUUID();
  const slotId = resolveSlotId(medium, input.modelId);
  const spec = await specFor(scope, medium, input, signal).catch((cause: unknown) => {
    if (signal.aborted) throw cause;
    throw Object.assign(cause instanceof Error ? cause : new Error(String(cause)), { mediaTaskRejected: true });
  });
  const task: Task = {
    directory: input.directory,
    outputDirectory: input.outputDirectory,
    medium,
    ...(options.nodeId ? { nodeId: options.nodeId } : {}),
    ...(options.canvasPath ? { canvasPath: options.canvasPath } : {}),
  };
  signal.throwIfAborted();
  await scope.client.storage.writeJson(key(id), task);
  signal.throwIfAborted();
  const result = await scope.client.ai.scenarioJobs.submit(spec, { clientSubmissionId: id, selection: { slotId } }).catch((cause: unknown) => {
    const code = String((cause as { reasonCode?: string })?.reasonCode ?? "")
      .toLowerCase()
      .replaceAll("_", "-");
    if (
      !signal.aborted &&
      cause instanceof Error &&
      ["ai-input-invalid", "ai-media-option-unsupported", "sdk-local-app-input-invalid", "ai-route-unsupported"].includes(code)
    )
      Object.assign(cause, { mediaTaskRejected: true });
    throw cause;
  });
  if (options.isCancelled?.()) await scope.client.ai.scenarioJobs.cancel(result.job.jobId, "User canceled this shot");
  return (await collect(scope, task, id, result.job, signal, options)) as { mediaType: T; path: string; mimeType: string }[];
}

export async function resumeMedia(directory: string, id: string, wait: AbortSignal, options?: NodeMediaTaskOptions) {
  const scope = currentScope(),
    signal = AbortSignal.any([wait, scope.signal]);
  const { value } = await scope.client.storage.readJson(key(id));
  const task = value as Task | null;
  if (
    !task ||
    task.directory !== directory ||
    (options?.nodeId && options.nodeId !== task.nodeId) ||
    (options?.canvasPath && options.canvasPath !== task.canvasPath)
  )
    throw new Error("此生成任务不属于当前项目节点");
  const { job } = await scope.client.ai.scenarioJobs.lookupSubmission(id).catch(async (cause: unknown) => {
    signal.throwIfAborted();
    const code = String((cause as { reasonCode?: string })?.reasonCode ?? "")
      .toLowerCase()
      .replaceAll("_", "-");
    if (code === "ai-media-job-not-found") {
      await options?.onStatus?.({ taskId: id, state: "failed", resumable: false, nodeId: task.nodeId, canvasPath: task.canvasPath });
      throw new Error("无法恢复此任务。请检查项目中已保存的素材，再决定是否重新生成。");
    }
    throw cause;
  });
  signal.throwIfAborted();
  return collect(scope, task, id, job, signal, options ?? {});
}

async function collect(scope: NimiAppScope, task: Task, id: string, job: NimiLocalAppScenarioJob, signal: AbortSignal, options: NodeMediaTaskOptions) {
  signal.throwIfAborted();
  if (["submitted", "queued", "running"].includes(job.status)) {
    await options.onStatus?.({ taskId: id, state: "running", resumable: true, nodeId: task.nodeId, canvasPath: task.canvasPath });
  }
  const scenarioTypes = { image: ScenarioType.IMAGE_GENERATE, video: ScenarioType.VIDEO_GENERATE, audio: ScenarioType.SPEECH_SYNTHESIZE };
  const { artifacts } = await observeNimiRuntimeScenarioJob({
    ai: createNimiLocalAppRuntimeScenarioJobClient(scope.client.ai),
    jobId: job.jobId,
    scenarioType: scenarioTypes[task.medium],
    signal,
  });
  if (!artifacts.length) throw new Error("镜头任务没有生成文件");
  const files = useWorkspaceFiles(task.directory);
  let parent = "";
  for (const part of task.outputDirectory.split("/")) {
    signal.throwIfAborted();
    parent = parent ? parent + "/" + part : part;
    try {
      await files.mkdir(parent);
    } catch (cause) {
      if (!axios.isAxiosError(cause) || cause.response?.status !== 409) throw cause;
    }
  }
  const extensions: Record<string, string> = {
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/webp": "webp",
    "video/mp4": "mp4",
    "audio/wav": "wav",
    "audio/mpeg": "mp3",
    "audio/flac": "flac",
    "audio/ogg": "ogg",
  };
  const results = [];
  for (const artifact of artifacts) {
    signal.throwIfAborted();
    if (!extensions[artifact.mimeType] || !artifact.mimeType.startsWith(task.medium + "/")) throw new Error("生成文件与节点类型不一致");
    const path = `${task.outputDirectory}/${id}-${artifact.sha256}.${extensions[artifact.mimeType]}`;
    const { bytes } = await scope.client.ai.artifacts.read(artifact.artifactId);
    signal.throwIfAborted();
    try {
      await files.write(path, new Uint8Array(bytes).buffer, true, signal);
    } catch (cause) {
      if (!axios.isAxiosError(cause) || cause.response?.status !== 409) throw cause;
      const digest = await crypto.subtle.digest("SHA-256", await files.read(path));
      if (Array.from(new Uint8Array(digest), (n) => n.toString(16).padStart(2, "0")).join("") !== artifact.sha256.toLowerCase())
        throw new Error("同名生成文件已被修改，请保留现有文件");
    }
    results.push({ mediaType: task.medium, path, mimeType: artifact.mimeType });
  }
  signal.throwIfAborted();
  return results;
}

export async function cancelMedia(directory: string, id: string) {
  const scope = currentScope();
  const { value } = await scope.client.storage.readJson(key(id));
  if ((value as Task | null)?.directory !== directory) throw new Error("此任务不属于当前工作区");
  const { job } = await scope.client.ai.scenarioJobs.lookupSubmission(id);
  await scope.client.ai.scenarioJobs.cancel(job.jobId, "User canceled this shot");
}
