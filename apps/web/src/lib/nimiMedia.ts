import axios from "axios";
import type { NimiAppScope } from "@nimiplatform/app-shell";
import { createNimiLocalAppRuntimeScenarioJobClient, type NimiLocalAppScenarioJob, type NimiLocalAppScenarioJobSpec } from "@nimiplatform/sdk/app";
import type { NimiAIConfigEffectiveSelection, NimiMediaInputItem } from "@nimiplatform/sdk/ai";
import { observeNimiRuntimeScenarioJob } from "@nimiplatform/sdk/runtime";
import { ScenarioType } from "@nimiplatform/sdk/runtime/generated";
import type { NodeImageRequest, NodeVideoRequest, NodeAudioRequest, NodeMediaModel, NodeMediaTaskOptions } from "@toonflow/nodes-scaffold/nodeAi";
import { currentScope, labelForSelection, modelSlots, nimiRuntimeOnline } from "./nimiAi";
import useWorkspaceFiles from "./workspaceFiles";

type Medium = "image" | "video" | "audio";
type Input = NodeImageRequest | NodeVideoRequest | NodeAudioRequest;
type Task = { directory: string; outputDirectory: string; medium: Medium; nodeId?: string; canvasPath?: string; cancelled?: boolean };
const contracts = { image: "image.generate", video: "video.generate", audio: "audio.synthesize" } as const;
const fallbacks = { image: "Image Generation", video: "Video Generation", audio: "Voiceover Speech" } as const;
const localImageSizes = ["1K", "2K", "4K"] as const;
const localImageRatios = ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9", "2:1", "4:1"] as const;
const cancelledTasks = new Set<string>();

function rememberCancelledTask(id: string) {
  cancelledTasks.add(id);
  if (cancelledTasks.size > 1000) {
    const oldest = cancelledTasks.values().next().value;
    if (oldest) cancelledTasks.delete(oldest);
  }
}

function isCancelledTask(id: string, options?: NodeMediaTaskOptions, task?: Task | null): boolean {
  return Boolean(task?.cancelled || cancelledTasks.has(id) || options?.isCancelled?.());
}

function createCancelError(): DOMException {
  return new DOMException("生成已取消", "AbortError");
}

function isNotFoundReason(cause: unknown): boolean {
  const code = String((cause as { reasonCode?: string })?.reasonCode ?? "")
    .toLowerCase()
    .replaceAll("_", "-");
  return code === "app-storage-entry-not-found" || code === "not-found" || code === "ai-media-job-not-found";
}

function rawCapabilityProfile(selection: NimiAIConfigEffectiveSelection | undefined) {
  return (
    selection?.capabilityProfile ??
    (selection?.resource?.oneofKind === "local"
      ? selection.resource.local.capabilityProfile
      : selection?.resource?.oneofKind === "cloud"
        ? selection.resource.cloud.target.capabilityProfile
        : selection?.resource?.oneofKind === "external"
          ? selection.resource.external.target.capabilityProfile
          : undefined)
  );
}

function imageCapabilityProfile(selection: NimiAIConfigEffectiveSelection | undefined) {
  const profile = rawCapabilityProfile(selection);
  return profile?.detail?.oneofKind === "image" ? profile.detail.image : undefined;
}

export function imageModelOptionsForSelection(selection: NimiAIConfigEffectiveSelection | undefined): Pick<NodeMediaModel, "imageSizes" | "imageRatios"> {
  const profile = imageCapabilityProfile(selection);
  if (selection?.resource?.oneofKind === "local") {
    return {
      imageSizes: profile?.supportedSizes.length ? [...profile.supportedSizes] : [...localImageSizes],
      imageRatios: profile?.supportedAspectRatios.length ? [...profile.supportedAspectRatios] : [...localImageRatios],
    };
  }
  return {
    ...(profile?.supportedSizes.length ? { imageSizes: [...profile.supportedSizes] } : {}),
    ...(profile?.supportedAspectRatios.length ? { imageRatios: [...profile.supportedAspectRatios] } : {}),
  };
}

function alignLocalImageDimension(value: number) {
  return Math.max(64, Math.min(4096, Math.round(value / 64) * 64));
}

export function buildImageGenerateSpec(
  selection: NimiAIConfigEffectiveSelection | undefined,
  value: Pick<NodeImageRequest, "prompt" | "size" | "ratio"> & { negativePrompt?: string },
  referenceIds: readonly string[] = [],
): Extract<NimiLocalAppScenarioJobSpec, { type: "image-generate" }> {
  const capabilityProfile = rawCapabilityProfile(selection);
  const profile = capabilityProfile?.detail?.oneofKind === "image" ? capabilityProfile.detail.image : undefined;
  let size = value.size ?? "",
    aspectRatio = value.ratio ?? "";
  if (profile?.supportedAspectRatios.length && aspectRatio && !profile.supportedAspectRatios.includes(aspectRatio)) {
    throw new Error(`当前图片模型不支持比例 ${aspectRatio}，可选：${profile.supportedAspectRatios.join("、")}`);
  }
  if (profile?.supportedSizes.length && size && !profile.supportedSizes.includes(size)) {
    throw new Error(`当前图片模型不支持分辨率 ${size}，可选：${profile.supportedSizes.join("、")}`);
  }
  if (selection?.resource?.oneofKind === "local") {
    if (size || aspectRatio) {
      let longEdge: number;
      let parsedSize: [number, number] | undefined;
      if (!size) {
        longEdge = 1024;
      } else {
        const tier = /^(1|2|4)K$/.exec(size);
        const dims = /^(\d+)x(\d+)$/.exec(size);
        if (tier) {
          longEdge = Number(tier[1]) * 1024;
        } else if (dims && Number(dims[1]) > 0 && Number(dims[2]) > 0) {
          parsedSize = [Number(dims[1]), Number(dims[2])];
          longEdge = Math.max(parsedSize[0], parsedSize[1]);
        } else {
          throw new Error("请选择有效的图片长宽比和分辨率");
        }
      }
      if (aspectRatio) {
        const ratio = /^(\d+):(\d+)$/.exec(aspectRatio);
        if (!ratio || !Number(ratio[1]) || !Number(ratio[2])) throw new Error("请选择有效的图片长宽比和分辨率");
        const r = Number(ratio[1]) / Number(ratio[2]);
        const clampedLong = alignLocalImageDimension(longEdge);
        const rawShort = r >= 1 ? clampedLong / r : clampedLong * r;
        if (rawShort < 64) {
          throw new Error(`当前图片模型无法在 ${size || "1K"} 分辨率下保持比例 ${aspectRatio}`);
        }
        const alignedShort = alignLocalImageDimension(rawShort);
        size = r >= 1 ? `${clampedLong}x${alignedShort}` : `${alignedShort}x${clampedLong}`;
      } else if (parsedSize) {
        size = `${alignLocalImageDimension(parsedSize[0])}x${alignLocalImageDimension(parsedSize[1])}`;
      } else {
        const clampedLong = alignLocalImageDimension(longEdge);
        size = `${clampedLong}x${clampedLong}`;
      }
    }
    aspectRatio = "";
  } else {
    const ignored = capabilityProfile?.silentIgnoreFields ?? [];
    if (aspectRatio && ignored.some((field) => field === "aspectRatio" || field === "aspect_ratio")) {
      throw new Error(`当前图片模型不支持设置比例 ${aspectRatio}`);
    }
    if (size && ignored.includes("size")) {
      throw new Error(`当前图片模型不支持设置分辨率 ${size}`);
    }
  }
  const negativePrompt = profile?.supportsNegativePrompt === false ? "" : (value.negativePrompt ?? "");
  const inputs: NimiMediaInputItem[] = referenceIds.map((artifactId) => ({
    role: "reference",
    mediaKind: "image",
    ref: { artifactId },
  }));
  return {
    type: "image-generate",
    prompt: value.prompt,
    negativePrompt,
    size,
    aspectRatio,
    quality: "",
    style: "",
    ...(inputs.length > 0 ? { inputs } : {}),
  };
}

export async function listMedia(signal?: AbortSignal) {
  if (!nimiRuntimeOnline.value) return [];
  const scope = currentScope();
  const entries = await Promise.all(
    (Object.keys(contracts) as Medium[]).map(async (type): Promise<NodeMediaModel | undefined> => {
      const slotId = modelSlots[type];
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
      if (type === "image") Object.assign(model, imageModelOptionsForSelection(selected));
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

async function specFor(scope: NimiAppScope, medium: Medium, input: Input, signal: AbortSignal): Promise<NimiLocalAppScenarioJobSpec> {
  if (input.other && Object.keys(input.other).length) throw new Error("当前模型不支持节点中保存的自定义参数，请清空这些参数后再试");
  if (medium === "image") {
    const value = input as NodeImageRequest;
    const references = value.images ?? [];
    if (references.length > 14) throw new Error("一次生成最多可提交 14 张参考图像");
    const referenceIds: string[] = [];
    for (const reference of references) {
      referenceIds.push(await upload(scope, value.directory, reference, signal));
    }
    const config = await scope.client.aiConfig.get({ slotId: modelSlots.image });
    const selected = config.effectiveSelections.find((slot) => slot.capabilityContract === "image.generate");
    return buildImageGenerateSpec(selected, value, referenceIds);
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
  const slotId = modelSlots[medium];
  if (isCancelledTask(id, options)) throw createCancelError();
  if (input.providerId !== "nimi" || input.modelId !== slotId) throw Object.assign(new Error("请重新选择媒体模型"), { mediaTaskRejected: true });
  const spec = await specFor(scope, medium, input, signal).catch((cause: unknown) => {
    if (signal.aborted || isCancelledTask(id, options)) throw cause;
    throw Object.assign(cause instanceof Error ? cause : new Error(String(cause)), { mediaTaskRejected: true });
  });
  const task: Task = {
    directory: input.directory,
    outputDirectory: input.outputDirectory,
    medium,
    ...(options.nodeId ? { nodeId: options.nodeId } : {}),
    ...(options.canvasPath ? { canvasPath: options.canvasPath } : {}),
  };
  if (isCancelledTask(id, options)) throw createCancelError();
  signal.throwIfAborted();
  await scope.client.storage.writeJson(key(id), task);
  if (isCancelledTask(id, options)) {
    await scope.client.storage.writeJson(key(id), { ...task, cancelled: true }).catch(() => undefined);
    throw createCancelError();
  }
  signal.throwIfAborted();
  const result = await scope.client.ai.scenarioJobs.submit(spec, { clientSubmissionId: id, selection: { slotId } }).catch((cause: unknown) => {
    const code = String((cause as { reasonCode?: string })?.reasonCode ?? "")
      .toLowerCase()
      .replaceAll("_", "-");
    if (
      !signal.aborted &&
      !isCancelledTask(id, options) &&
      cause instanceof Error &&
      ["ai-input-invalid", "ai-media-option-unsupported", "sdk-local-app-input-invalid", "ai-route-unsupported"].includes(code)
    )
      Object.assign(cause, { mediaTaskRejected: true });
    throw cause;
  });
  if (isCancelledTask(id, options) || (!options.taskId && wait.aborted)) {
    await scope.client.storage.writeJson(key(id), { ...task, cancelled: true }).catch(() => undefined);
    await scope.client.ai.scenarioJobs.cancel(result.job.jobId, "User canceled this shot").catch(() => undefined);
    throw createCancelError();
  }
  signal.throwIfAborted();
  return (await collect(scope, task, id, result.job, signal, options, !options.taskId ? wait : undefined)) as { mediaType: T; path: string; mimeType: string }[];
}

export async function resumeMedia(directory: string, id: string, wait: AbortSignal, options?: NodeMediaTaskOptions) {
  const scope = currentScope(),
    signal = AbortSignal.any([wait, scope.signal]);
  if (isCancelledTask(id, options)) throw createCancelError();
  const { value } = await scope.client.storage.readJson(key(id));
  const task = value as Task | null;
  if (
    !task ||
    task.directory !== directory ||
    (options?.nodeId && options.nodeId !== task.nodeId) ||
    (options?.canvasPath && options.canvasPath !== task.canvasPath)
  )
    throw new Error("此生成任务不属于当前项目节点");
  if (isCancelledTask(id, options, task)) throw createCancelError();
  const { job } = await scope.client.ai.scenarioJobs.lookupSubmission(id).catch(async (cause: unknown) => {
    if (isCancelledTask(id, options, task)) throw createCancelError();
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
  if (isCancelledTask(id, options, task)) throw createCancelError();
  signal.throwIfAborted();
  return collect(scope, task, id, job, signal, options ?? {});
}

async function collect(
  scope: NimiAppScope,
  task: Task,
  id: string,
  job: NimiLocalAppScenarioJob,
  signal: AbortSignal,
  options: NodeMediaTaskOptions,
  cancelSignal?: AbortSignal,
) {
  if (isCancelledTask(id, options, task)) throw createCancelError();
  signal.throwIfAborted();
  if (["submitted", "queued", "running"].includes(job.status)) {
    await options.onStatus?.({ taskId: id, state: "running", resumable: true, nodeId: task.nodeId, canvasPath: task.canvasPath });
  }
  if (isCancelledTask(id, options, task)) throw createCancelError();
  const scenarioTypes = { image: ScenarioType.IMAGE_GENERATE, video: ScenarioType.VIDEO_GENERATE, audio: ScenarioType.SPEECH_SYNTHESIZE };
  const { artifacts } = await observeNimiRuntimeScenarioJob({
    ai: createNimiLocalAppRuntimeScenarioJobClient(scope.client.ai),
    jobId: job.jobId,
    scenarioType: scenarioTypes[task.medium],
    signal,
    ...(cancelSignal ? { cancelSignal } : {}),
  });
  if (isCancelledTask(id, options, task)) throw createCancelError();
  signal.throwIfAborted();
  if (!artifacts.length) throw new Error("镜头任务没有生成文件");
  const files = useWorkspaceFiles(task.directory);
  let parent = "";
  for (const part of task.outputDirectory.split("/")) {
    if (isCancelledTask(id, options, task)) throw createCancelError();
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
    if (isCancelledTask(id, options, task)) throw createCancelError();
    signal.throwIfAborted();
    if (!extensions[artifact.mimeType] || !artifact.mimeType.startsWith(task.medium + "/")) throw new Error("生成文件与节点类型不一致");
    const path = `${task.outputDirectory}/${id}-${artifact.sha256}.${extensions[artifact.mimeType]}`;
    const { bytes } = await scope.client.ai.artifacts.read(artifact.artifactId);
    if (isCancelledTask(id, options, task)) throw createCancelError();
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
  if (isCancelledTask(id, options, task)) throw createCancelError();
  signal.throwIfAborted();
  return results;
}

export async function cancelMedia(directory: string, id: string) {
  const scope = currentScope();
  rememberCancelledTask(id);
  const stored = await scope.client.storage.readJson(key(id)).catch((cause: unknown) => {
    if (isNotFoundReason(cause)) return { value: null };
    throw cause;
  });
  const task = stored.value as Task | null;
  if (task) {
    if (task.directory !== directory) {
      cancelledTasks.delete(id);
      throw new Error("此任务不属于当前工作区");
    }
    if (!task.cancelled) {
      await scope.client.storage.writeJson(key(id), { ...task, cancelled: true });
    }
  }
  const lookup = await scope.client.ai.scenarioJobs.lookupSubmission(id).catch((cause: unknown) => {
    if (isNotFoundReason(cause)) return null;
    throw cause;
  });
  if (!lookup) return;
  if (["submitted", "queued", "running"].includes(lookup.job.status)) {
    await scope.client.ai.scenarioJobs.cancel(lookup.job.jobId, "User canceled this shot").catch((cause: unknown) => {
      if (isNotFoundReason(cause)) return;
      const status = String((cause as { details?: { scenarioJobStatus?: string } })?.details?.scenarioJobStatus ?? "").toUpperCase();
      if (["CANCELED", "FAILED", "TIMEOUT", "COMPLETED"].includes(status)) return;
      throw cause;
    });
  }
}
