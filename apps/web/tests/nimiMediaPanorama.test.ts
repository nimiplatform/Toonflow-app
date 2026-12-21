import { describe, expect, it, mock } from "bun:test";
import { ref, shallowRef } from "vue";
import type { NimiAIConfigEffectiveSelection } from "@nimiplatform/sdk/ai";
import type { NodeMediaModel } from "@toonflow/nodes-scaffold/runtime";

const writtenPaths: string[] = [];

// Avoid browser-only Pinia/i18n side effects when importing nimiMedia in unit tests.
mock.module("../src/lib/workspaceFiles", () => ({
  default: () => ({
    read: async () => new ArrayBuffer(0),
    mkdir: async () => undefined,
    write: async (path: string) => {
      writtenPaths.push(path);
    },
  }),
}));

const { useImageModelForm } = await import("@toonflow/node-shared/useModelForm");
const { buildImageGenerateSpec, cancelMedia, generateMedia, imageModelOptionsForSelection, listMedia, resumeMedia } = await import("../src/lib/nimiMedia.ts");
const { setNimiShell } = await import("../src/lib/nimiAi.ts");

function makeLocalImageSelection(options: { supportsNegativePrompt?: boolean } = {}): NimiAIConfigEffectiveSelection {
  return {
    capabilityContract: "image.generate",
    state: "ready",
    reasons: [],
    resource: {
      oneofKind: "local",
      local: {
        loadoutRef: "local-sd-loadout",
        label: "Local SD",
        capabilityContract: "image.generate",
        implementation: {
          implementationId: "local.image.generate.stable-diffusion-cpp",
          driverId: "nimi.runtime.driver.stable-diffusion-cpp",
          driverDialect: "stable-diffusion.cpp/image-generate/v5",
        },
        implementationSupportedFeatures: [],
        configuredFeatures: [],
        state: "ready",
        reasons: [],
        capabilityProfile: {
          wireDialect: "sdcpp.diffusion",
          inputRoles: [],
          silentIgnoreFields: [],
          detail: {
            oneofKind: "image",
            image: {
              supportedBackgrounds: [],
              supportedControlTypes: [],
              supportedOutputFormats: ["png"],
              supportedSizes: [],
              supportedAspectRatios: [],
              supportsNegativePrompt: options.supportsNegativePrompt ?? false,
              supportsSeed: true,
              supportsStrength: false,
              supportedScales: [],
            },
          },
        },
      },
    },
  };
}

function makeCloudImageSelection(options: {
  supportedSizes?: string[];
  supportedAspectRatios?: string[];
  supportsNegativePrompt?: boolean;
  silentIgnoreFields?: string[];
} = {}): NimiAIConfigEffectiveSelection {
  return {
    capabilityContract: "image.generate",
    state: "ready",
    reasons: [],
    resource: {
      oneofKind: "cloud",
      cloud: {
        connector: {
          connectorRef: "cloud-conn",
          label: "Cloud",
          provider: "gemini",
          state: "ready",
          reasons: [],
        },
        target: {
          connectorRef: "cloud-conn",
          label: "Cloud Image",
          capabilityContract: "image.generate",
          target: {
            provider: "gemini",
            modelId: "cloud-image-1",
            wireDialect: "gemini.images",
            targetSource: "catalog",
          },
          supportedFeatures: [],
          state: "ready",
          reasons: [],
          capabilityProfile: {
            wireDialect: "gemini.images",
            inputRoles: [],
            silentIgnoreFields: options.silentIgnoreFields ?? [],
            detail: {
              oneofKind: "image",
              image: {
                supportedBackgrounds: [],
                supportedControlTypes: [],
                supportedOutputFormats: ["png"],
                supportedSizes: options.supportedSizes ?? ["1K", "2K", "4K"],
                supportedAspectRatios: options.supportedAspectRatios ?? ["1:1", "16:9", "9:16", "2:1", "4:1"],
                supportsNegativePrompt: options.supportsNegativePrompt ?? true,
                supportsSeed: true,
                supportsStrength: false,
                supportedScales: [],
              },
            },
          },
        },
      },
    },
  };
}

describe("useImageModelForm panorama ratio preservation", () => {
  it("preserves 2:1 and 4:1 panorama ratios when the selected model omits imageRatios", () => {
    for (const panoramaRatio of ["2:1", "4:1"] as const) {
      const data = ref({ model: '["nimi","image"]', other: {}, size: "", ratio: panoramaRatio });
      const model = shallowRef<NodeMediaModel | undefined>(undefined);
      const { ratioOptions, sizeOptions } = useImageModelForm(data, model);

      model.value = {
        type: "image",
        providerId: "nimi",
        providerLabel: "Nimi",
        modelId: "image",
        label: "Cloud Image",
      };

      expect(data.value.ratio).toBe(panoramaRatio);
      expect(ratioOptions.value).toContain(panoramaRatio);
      expect(ratioOptions.value).toContain("16:9");
      expect(data.value.size).toBe("2K");
      expect(sizeOptions.value).toEqual(["2K"]);
    }
  });

  it("preserves 2:1 and 4:1 panorama ratios for local SD models returned by imageModelOptionsForSelection", () => {
    const localOptions = imageModelOptionsForSelection(makeLocalImageSelection());
    expect(localOptions.imageSizes).toEqual(["1K", "2K", "4K"]);
    expect(localOptions.imageRatios).toContain("21:9");
    expect(localOptions.imageRatios).toContain("2:1");
    expect(localOptions.imageRatios).toContain("4:1");
    expect(localOptions.imageRatios).toContain("16:9");

    for (const panoramaRatio of ["2:1", "4:1"] as const) {
      const data = ref({ model: '["nimi","image"]', other: {}, size: "", ratio: panoramaRatio });
      const model = shallowRef<NodeMediaModel | undefined>(undefined);
      useImageModelForm(data, model);

      model.value = {
        type: "image",
        providerId: "nimi",
        providerLabel: "Nimi",
        modelId: "image",
        label: "Local SD",
        ...localOptions,
      };

      expect(data.value.ratio).toBe(panoramaRatio);
      expect(data.value.size).toBe("1K");
    }
  });

  it("keeps standard image node initialization at 16:9, preserves saved Nimi wide ratios/sizes, and keeps non-Nimi allowlist resets", () => {
    const standardData = ref({ model: '["nimi","image"]', other: {}, size: "", ratio: "16:9" });
    const standardModel = shallowRef<NodeMediaModel | undefined>(undefined);
    const { ratioOptions: standardRatios } = useImageModelForm(standardData, standardModel);

    standardModel.value = {
      type: "image",
      providerId: "nimi",
      providerLabel: "Nimi",
      modelId: "image",
      label: "Default Image",
    };
    expect(standardData.value.ratio).toBe("16:9");
    expect(standardRatios.value).toEqual(["16:9"]);

    // Existing project wide ratio & size on a Nimi slot must NOT be silently overwritten when the selected model is restrictive.
    const nimiRestrictedData = ref({ model: '["nimi","image"]', other: {}, size: "4K", ratio: "2:1" });
    const nimiRestrictedModel = shallowRef<NodeMediaModel | undefined>(undefined);
    useImageModelForm(nimiRestrictedData, nimiRestrictedModel);
    nimiRestrictedModel.value = {
      type: "image",
      providerId: "nimi",
      providerLabel: "Nimi",
      modelId: "image",
      label: "Restricted Cloud",
      imageSizes: ["1K", "2K"],
      imageRatios: ["1:1", "16:9", "9:16"],
    };
    expect(nimiRestrictedData.value.ratio).toBe("2:1");
    expect(nimiRestrictedData.value.size).toBe("4K");

    // Non-Nimi upstream providers keep explicit allowlist reset behavior.
    const nonNimiData = ref({ model: '["custom","img"]', other: {}, size: "2K", ratio: "2:1" });
    const nonNimiModel = shallowRef<NodeMediaModel | undefined>(undefined);
    useImageModelForm(nonNimiData, nonNimiModel);
    nonNimiModel.value = {
      type: "image",
      providerId: "custom",
      providerLabel: "Custom",
      modelId: "img",
      label: "Restricted Custom",
      imageSizes: ["1K", "2K"],
      imageRatios: ["1:1", "16:9", "9:16"],
    };
    expect(nonNimiData.value.ratio).toBe("16:9");
  });
});

describe("nimiMedia image request construction for local SD and cloud profiles", () => {
  it("converts local SD 2:1 and 4:1 panorama ratios to 64-aligned WIDTHxHEIGHT with empty aspectRatio and gated negativePrompt", () => {
    const localNoNeg = makeLocalImageSelection({ supportsNegativePrompt: false });
    const cases = [
      { size: "1K", ratio: "2:1", expectedSize: "1024x512" },
      { size: "1K", ratio: "4:1", expectedSize: "1024x256" },
      { size: "2K", ratio: "2:1", expectedSize: "2048x1024" },
      { size: "2K", ratio: "4:1", expectedSize: "2048x512" },
      { size: "4K", ratio: "2:1", expectedSize: "4096x2048" },
      { size: "4K", ratio: "4:1", expectedSize: "4096x1024" },
      { size: "", ratio: "2:1", expectedSize: "1024x512" },
      { size: "", ratio: "4:1", expectedSize: "1024x256" },
      { size: "1K", ratio: "21:9", expectedSize: "1024x448" },
    ];

    for (const item of cases) {
      const spec = buildImageGenerateSpec(localNoNeg, {
        prompt: "A wide mountain panorama",
        negativePrompt: "blurry, watermark",
        size: item.size,
        ratio: item.ratio,
      });
      expect(spec.size).toBe(item.expectedSize);
      expect(spec.aspectRatio).toBe("");
      expect(spec.negativePrompt).toBe("");
      const [width, height] = spec.size.split("x").map(Number);
      expect(width! % 64).toBe(0);
      expect(height! % 64).toBe(0);
      expect(width!).toBeGreaterThanOrEqual(64);
      expect(height!).toBeGreaterThanOrEqual(64);
      expect(width!).toBeLessThanOrEqual(4096);
      expect(height!).toBeLessThanOrEqual(4096);
    }

    // When a local SD recipe supports negative prompts, preserve them if provided.
    const localWithNeg = makeLocalImageSelection({ supportsNegativePrompt: true });
    const specWithNeg = buildImageGenerateSpec(localWithNeg, {
      prompt: "Equirectangular panorama",
      negativePrompt: "seams, border",
      size: "2K",
      ratio: "2:1",
    });
    expect(specWithNeg.size).toBe("2048x1024");
    expect(specWithNeg.aspectRatio).toBe("");
    expect(specWithNeg.negativePrompt).toBe("seams, border");

    // Empty size & ratio defers to recipe defaults; explicit WIDTHxHEIGHT stays 64-aligned; invalid inputs fail closed.
    const defaultSpec = buildImageGenerateSpec(localNoNeg, { prompt: "Default", size: "", ratio: "" });
    expect(defaultSpec.size).toBe("");
    expect(defaultSpec.aspectRatio).toBe("");

    const exactSpec = buildImageGenerateSpec(localNoNeg, { prompt: "Exact", size: "1024x512", ratio: "" });
    expect(exactSpec.size).toBe("1024x512");
    expect(exactSpec.aspectRatio).toBe("");

    expect(() => buildImageGenerateSpec(localNoNeg, { prompt: "Invalid tier", size: "3K", ratio: "2:1" })).toThrow("请选择有效的图片长宽比和分辨率");
    expect(() => buildImageGenerateSpec(localNoNeg, { prompt: "Invalid ratio", size: "1K", ratio: "0:1" })).toThrow("请选择有效的图片长宽比和分辨率");
    expect(() => buildImageGenerateSpec(localNoNeg, { prompt: "Extreme ratio", size: "1K", ratio: "20:1" })).toThrow("无法在 1K 分辨率下保持比例 20:1");
  });

  it("fails clearly without distorting when a model does not support the requested aspect ratio or size", async () => {
    const restrictedCloud = makeCloudImageSelection({
      supportedSizes: ["1K", "2K"],
      supportedAspectRatios: ["1:1", "16:9", "9:16"],
    });
    expect(() => buildImageGenerateSpec(restrictedCloud, { prompt: "Panorama", size: "2K", ratio: "2:1" })).toThrow("当前图片模型不支持比例 2:1");
    expect(() => buildImageGenerateSpec(restrictedCloud, { prompt: "Hi-res", size: "4K", ratio: "16:9" })).toThrow("当前图片模型不支持分辨率 4K");

    const silentIgnoreCloud = makeCloudImageSelection({
      supportedSizes: [],
      supportedAspectRatios: [],
      silentIgnoreFields: ["aspectRatio", "size"],
    });
    expect(() => buildImageGenerateSpec(silentIgnoreCloud, { prompt: "Wide", size: "", ratio: "4:1" })).toThrow("当前图片模型不支持设置比例 4:1");
    expect(() => buildImageGenerateSpec(silentIgnoreCloud, { prompt: "Sized", size: "2K", ratio: "" })).toThrow("当前图片模型不支持设置分辨率 2K");

    let submitCount = 0;
    const fakeScope = {
      signal: new AbortController().signal,
      client: {
        aiConfig: {
          get: async () => ({ effectiveSelections: [restrictedCloud] }),
        },
        storage: {
          writeJson: async () => undefined,
        },
        ai: {
          scenarioJobs: {
            submit: async () => {
              submitCount += 1;
              throw new Error("should not submit unsupported ratio");
            },
          },
        },
      },
    };
    setNimiShell({ scope: fakeScope } as unknown as Parameters<typeof setNimiShell>[0], false);
    let caught: (Error & { mediaTaskRejected?: boolean }) | undefined;
    try {
      await generateMedia(
        "image",
        {
          directory: "/project",
          outputDirectory: "assets/node-unsupported",
          providerId: "nimi",
          modelId: "image",
          prompt: "Wide panorama",
          size: "2K",
          ratio: "4:1",
        },
        new AbortController().signal,
        { taskId: crypto.randomUUID() },
      );
    } catch (error) {
      caught = error as Error & { mediaTaskRejected?: boolean };
    }
    expect(caught?.message).toContain("当前图片模型不支持比例 4:1");
    expect(caught?.mediaTaskRejected).toBe(true);
    expect(submitCount).toBe(0);
  });

  it("preserves cloud size and 2:1 / 4:1 aspectRatio and respects supportsNegativePrompt", () => {
    const cloudWithNeg = makeCloudImageSelection({
      supportedSizes: ["1K", "2K", "4K"],
      supportedAspectRatios: ["1:1", "16:9", "2:1", "4:1"],
      supportsNegativePrompt: true,
    });
    expect(imageModelOptionsForSelection(cloudWithNeg)).toEqual({
      imageSizes: ["1K", "2K", "4K"],
      imageRatios: ["1:1", "16:9", "2:1", "4:1"],
    });

    const sphereSpec = buildImageGenerateSpec(cloudWithNeg, {
      prompt: "720 panorama",
      negativePrompt: "watermarks",
      size: "2K",
      ratio: "2:1",
    });
    expect(sphereSpec.size).toBe("2K");
    expect(sphereSpec.aspectRatio).toBe("2:1");
    expect(sphereSpec.negativePrompt).toBe("watermarks");

    const cloudNoNeg = makeCloudImageSelection({
      supportedSizes: ["2K"],
      supportedAspectRatios: ["16:9", "4:1"],
      supportsNegativePrompt: false,
    });
    const cylinderSpec = buildImageGenerateSpec(cloudNoNeg, {
      prompt: "360 cylinder panorama",
      negativePrompt: "text",
      size: "2K",
      ratio: "4:1",
    });
    expect(cylinderSpec.size).toBe("2K");
    expect(cylinderSpec.aspectRatio).toBe("4:1");
    expect(cylinderSpec.negativePrompt).toBe("");
  });

  it("wires listMedia -> useImageModelForm -> generateMedia end-to-end for local SD and cloud panorama requests", async () => {
    const submittedSpecs: unknown[] = [];
    let currentSelection: NimiAIConfigEffectiveSelection = makeLocalImageSelection({ supportsNegativePrompt: false });

    const abortController = new AbortController();
    const fakeScope = {
      signal: abortController.signal,
      client: {
        aiConfig: {
          get: async ({ slotId }: { slotId: string }) => ({
            effectiveSelections: slotId === "image" ? [currentSelection] : [],
          }),
        },
        storage: {
          writeJson: async () => undefined,
        },
        ai: {
          scenarioJobs: {
            submit: async (spec: unknown) => {
              submittedSpecs.push(spec);
              throw Object.assign(new Error("stop-after-submit-inspection"), { reasonCode: "ai-input-invalid" });
            },
          },
        },
      },
    };
    setNimiShell({ scope: fakeScope } as unknown as Parameters<typeof setNimiShell>[0], false);

    // 1. Local SD panorama 4:1
    const localModels = await listMedia();
    const localImageModel = localModels.find((m) => m.type === "image");
    expect(localImageModel).toBeDefined();
    expect(localImageModel?.imageRatios).toContain("4:1");

    const localData = ref({ model: '["nimi","image"]', other: {}, size: "2K", ratio: "4:1" });
    const localRef = shallowRef<NodeMediaModel | undefined>(undefined);
    useImageModelForm(localData, localRef);
    localRef.value = localImageModel;
    expect(localData.value.ratio).toBe("4:1");
    expect(localData.value.size).toBe("2K");

    await expect(
      generateMedia(
        "image",
        {
          directory: "/project",
          outputDirectory: "assets/node-1",
          providerId: "nimi",
          modelId: "image",
          prompt: "360 cylindrical panorama",
          size: localData.value.size,
          ratio: localData.value.ratio,
        },
        new AbortController().signal,
        {},
      ),
    ).rejects.toThrow("stop-after-submit-inspection");

    expect(submittedSpecs[0]).toMatchObject({
      type: "image-generate",
      size: "2048x512",
      aspectRatio: "",
      negativePrompt: "",
    });

    // 2. Cloud panorama 2:1 (with empty supportedAspectRatios in profile)
    currentSelection = makeCloudImageSelection({
      supportedSizes: ["2K"],
      supportedAspectRatios: [],
      supportsNegativePrompt: false,
    });
    const cloudModels = await listMedia();
    const cloudImageModel = cloudModels.find((m) => m.type === "image");
    expect(cloudImageModel).toBeDefined();
    expect(cloudImageModel?.imageRatios).toBeUndefined();

    const cloudData = ref({ model: '["nimi","image"]', other: {}, size: "2K", ratio: "2:1" });
    const cloudRef = shallowRef<NodeMediaModel | undefined>(undefined);
    useImageModelForm(cloudData, cloudRef);
    cloudRef.value = cloudImageModel;
    expect(cloudData.value.ratio).toBe("2:1");
    expect(cloudData.value.size).toBe("2K");

    await expect(
      generateMedia(
        "image",
        {
          directory: "/project",
          outputDirectory: "assets/node-2",
          providerId: "nimi",
          modelId: "image",
          prompt: "720 spherical panorama",
          size: cloudData.value.size,
          ratio: cloudData.value.ratio,
        },
        new AbortController().signal,
        {},
      ),
    ).rejects.toThrow("stop-after-submit-inspection");

    expect(submittedSpecs[1]).toMatchObject({
      type: "image-generate",
      size: "2K",
      aspectRatio: "2:1",
      negativePrompt: "",
    });
  });
});

describe("nimiMedia job cancellation guarantees", () => {
  it("cancels cleanly before submit and never writes a completed asset when cancel races with submit", async () => {
    writtenPaths.length = 0;
    const storage = new Map<string, unknown>();
    const canceledJobs: string[] = [];
    let getCalls = 0;
    const cloudSelection = makeCloudImageSelection({
      supportedSizes: ["2K"],
      supportedAspectRatios: ["16:9", "2:1"],
    });

    const notFound = (reasonCode: string) => Object.assign(new Error(reasonCode), { reasonCode });
    let isCancelledFlag = false;
    const taskIdBeforeSubmit = crypto.randomUUID();
    const taskIdRaceSubmit = crypto.randomUUID();

    const fakeScope = {
      signal: new AbortController().signal,
      client: {
        aiConfig: {
          get: async () => ({ effectiveSelections: [cloudSelection] }),
        },
        storage: {
          readJson: async (k: string) => {
            if (!storage.has(k)) throw notFound("APP_STORAGE_ENTRY_NOT_FOUND");
            return { value: storage.get(k) };
          },
          writeJson: async (k: string, value: unknown) => {
            storage.set(k, value);
          },
        },
        ai: {
          artifacts: {
            read: async () => ({ bytes: new Uint8Array([1, 2, 3]) }),
          },
          scenarioJobs: {
            lookupSubmission: async () => {
              throw notFound("AI_MEDIA_JOB_NOT_FOUND");
            },
            submit: async (_spec: unknown, opts: { clientSubmissionId: string }) => {
              if (opts.clientSubmissionId === taskIdRaceSubmit) {
                // Simulate user cancelling while submit was in flight.
                isCancelledFlag = true;
              }
              return { job: { jobId: `job-${opts.clientSubmissionId}`, status: "completed" } };
            },
            get: async () => {
              getCalls += 1;
              return {
                job: {
                  jobId: `job-${taskIdRaceSubmit}`,
                  status: "completed",
                  artifacts: [{ artifactId: "art-1", mimeType: "image/png", sha256: "abc" }],
                },
              };
            },
            cancel: async (jobId: string) => {
              canceledJobs.push(jobId);
              return { job: { jobId, status: "canceled" } };
            },
          },
        },
      },
    };
    setNimiShell({ scope: fakeScope } as unknown as Parameters<typeof setNimiShell>[0], false);

    // 1. Cancel before task has even been stored/submitted must succeed without throwing NOT_FOUND.
    await expect(cancelMedia("/project", taskIdBeforeSubmit)).resolves.toBeUndefined();
    await expect(
      generateMedia(
        "image",
        {
          directory: "/project",
          outputDirectory: "assets/node-cancel-pre",
          providerId: "nimi",
          modelId: "image",
          prompt: "Shot canceled before submit",
          size: "2K",
          ratio: "16:9",
        },
        new AbortController().signal,
        { taskId: taskIdBeforeSubmit },
      ),
    ).rejects.toThrow("生成已取消");

    // 2. Cancel racing with submit must cancel the submitted job and NEVER enter collect() or write files.
    await expect(
      generateMedia(
        "image",
        {
          directory: "/project",
          outputDirectory: "assets/node-cancel-race",
          providerId: "nimi",
          modelId: "image",
          prompt: "Shot canceled during submit",
          size: "2K",
          ratio: "16:9",
        },
        new AbortController().signal,
        { taskId: taskIdRaceSubmit, isCancelled: () => isCancelledFlag },
      ),
    ).rejects.toThrow("生成已取消");

    expect(canceledJobs).toEqual([`job-${taskIdRaceSubmit}`]);
    expect(getCalls).toBe(0);
    expect(writtenPaths).toEqual([]);

    // 3. Attempting to resume a cancelled task must reject and never produce a completed shot.
    await expect(resumeMedia("/project", taskIdRaceSubmit, new AbortController().signal)).rejects.toThrow("生成已取消");
    expect(writtenPaths).toEqual([]);
  });
});
