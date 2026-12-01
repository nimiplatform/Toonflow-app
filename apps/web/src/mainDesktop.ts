import { createDesktopNimiAppSession } from "@nimiplatform/kit/auth/app/desktop";
import { installNimiShellRuntimeBridge, openDesktopIntent } from "@nimiplatform/kit/shell/renderer/bridge";
import { mountNimi } from "./bootstrap/nimi";

installNimiShellRuntimeBridge();
mountNimi(createDesktopNimiAppSession(), async () => {
  const result = await openDesktopIntent({
    intent: { kind: "open-apps", appId: "io.github.nimiplatform.toonflow-app", section: "ai-models" },
  });
  if (result.status === "rejected") throw new Error(result.reasonCode);
});
