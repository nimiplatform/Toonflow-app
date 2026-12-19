import { describe, expect, it, mock } from "bun:test";
import { ref, shallowRef } from "vue";
import type { NimiAIConfigEffectiveSelection } from "@nimiplatform/sdk/ai";
import type { NodeMediaModel } from "@toonflow/nodes-scaffold/runtime";

// Avoid browser-only Pinia/i18n side effects when importing nimiMedia in unit tests.
mock.module("../src/lib/workspaceFiles", () => ({
  default: () => ({
    read: async () => new ArrayBuffer(0),
    mkdir: async () => undefined,
    write: async () => undefined,
  }),
}));

const { useImageModelForm } = await import("@toonflow/node-shared/useModelForm");
const { buildImageGenerateSpec, generateMedia, imageModelOptionsForSelection, listMedia } = await import("../src/lib/nimiMedia.ts");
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
            silentIgnoreFields: [],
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

  it("keeps standard image node initialization at 16:9 and enforces explicit model allowlists", () => {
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

    // Switching to a model with an explicit restrictive ratio list still resets unsupported ratios.
    const restrictedData = ref({ model: '["nimi","image"]', other: {}, size: "2K", ratio: "2:1" });
    const restrictedModel = shallowRef<NodeMediaModel | undefined>(undefined);
    useImageModelForm(restrictedData, restrictedModel);
    restrictedModel.value = {
      type: "image",
      providerId: "nimi",
      providerLabel: "Nimi",
      modelId: "image",
      label: "Restricted Cloud",
      imageSizes: ["1K", "2K"],
      imageRatios: ["1:1", "16:9", "9:16"],
    };
    expect(restrictedData.value.ratio).toBe("16:9");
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
