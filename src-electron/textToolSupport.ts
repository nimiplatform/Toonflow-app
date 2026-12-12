import type { NimiAIConfigEffectiveSelection } from "@nimiplatform/sdk/ai";

export const textSlotId = "main";

export function supportsAgentTools(selection: NimiAIConfigEffectiveSelection | undefined): boolean {
  if (!selection || selection.state !== "ready") return false;
  const profile =
    selection.capabilityProfile ??
    (selection.resource?.oneofKind === "local"
      ? selection.resource.local.capabilityProfile
      : selection.resource?.oneofKind === "cloud"
        ? selection.resource.cloud.target.capabilityProfile
        : selection.resource?.oneofKind === "external"
          ? selection.resource.external.target.capabilityProfile
          : undefined);
  const tools = profile?.detail?.oneofKind === "text" ? profile.detail.text.toolUse : undefined;
  return (
    !!tools?.supportsStream &&
    tools.supportsToolResultRoundTrip &&
    tools.supportedToolSpecKinds.includes("function") &&
    tools.supportedToolChoiceModes.includes("auto")
  );
}

export function selectionContextWindowTokens(selection: NimiAIConfigEffectiveSelection | undefined): number | undefined {
  if (!selection) return undefined;
  if (selection.capabilityProfile?.contextWindowTokens !== undefined) {
    return selection.capabilityProfile.contextWindowTokens;
  }
  const resource = selection.resource;
  if (!resource) return undefined;
  if (resource.oneofKind === "local") return resource.local.capabilityProfile?.contextWindowTokens;
  if (resource.oneofKind === "cloud") return resource.cloud.target.capabilityProfile?.contextWindowTokens;
  return resource.external.target.capabilityProfile?.contextWindowTokens ?? resource.external.target.contextLength;
}
