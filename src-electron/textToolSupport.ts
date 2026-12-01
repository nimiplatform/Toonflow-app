import type { NimiAIConfigEffectiveSelection } from "@nimiplatform/kit/core/sdk-contract";

export function supportsAgentTools(selection: NimiAIConfigEffectiveSelection | undefined): boolean {
  const resource = selection?.resource;
  if (!resource || selection?.state !== "ready") return false;
  const behaviors =
    resource.oneofKind === "local"
      ? resource.local.textBehaviors
      : resource.oneofKind === "cloud"
        ? resource.cloud.target.textBehaviors
        : resource.external.target.textBehaviors;
  const behavior = behaviors?.find((item) => item.kind === "tool-use" && item.configurationState === "configured");
  const tools = behavior?.configuredToolUse;
  return (
    !!tools?.supportsStream &&
    tools.supportsToolResultRoundTrip &&
    tools.supportedToolSpecKinds.includes("function") &&
    tools.supportedToolChoiceModes.includes("auto")
  );
}
