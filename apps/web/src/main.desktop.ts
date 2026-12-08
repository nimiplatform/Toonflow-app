import { ensureNimiShellMounted, type NimiShellBootstrap } from "@nimiplatform/app-shell/runtime";
import { mountNimi } from "./bootstrap/nimi";

const DESKTOP_SHELL_BOOTSTRAP: NimiShellBootstrap = {
  appId: "io.github.nimiplatform.toonflow-app",
  displayName: "Toonflow",
  surfaceTone: "auto",
  accessMode: "auth-required",
  carrier: "native",
  aiSlots: [
    { slotId: "main", capabilityContract: "text.generate", label: "Script & Storyboard", required: true },
    { slotId: "image", capabilityContract: "image.generate", label: "Image Generation", required: false },
    { slotId: "video", capabilityContract: "video.generate", label: "Video Generation", required: false },
    { slotId: "voice", capabilityContract: "audio.synthesize", label: "Voiceover Speech", required: false },
    { slotId: "hand-pose", capabilityContract: "vision.hand_landmarks", label: "Hand Pose Reference", required: false },
    { slotId: "normal-map", capabilityContract: "image.normal_map", label: "Material Normal Map", required: false },
  ],
};

if (!document.getElementById("nimi-shell-bootstrap")) {
  const script = document.createElement("script");
  script.id = "nimi-shell-bootstrap";
  script.type = "application/json";
  script.textContent = JSON.stringify(DESKTOP_SHELL_BOOTSTRAP);
  (document.head ?? document.documentElement).appendChild(script);
}

const shell = ensureNimiShellMounted(document);
if (shell) {
  window.addEventListener("pagehide", () => shell.session?.dispose(), { once: true });
  mountNimi(shell, false);
}
