import { ensureNimiShellMounted } from "@nimiplatform/app-shell/runtime";
import { mountNimi } from "./bootstrap/nimi";

if (!document.getElementById("nimi-shell-bootstrap") && typeof __NIMI_APP_SHELL_BOOTSTRAP__ !== "undefined") {
  const script = document.createElement("script");
  script.id = "nimi-shell-bootstrap";
  script.type = "application/json";
  script.textContent = JSON.stringify(__NIMI_APP_SHELL_BOOTSTRAP__);
  (document.head ?? document.documentElement).appendChild(script);
}

const shell = ensureNimiShellMounted(document);
if (shell) {
  window.addEventListener("pagehide", () => shell.session?.dispose(), { once: true });
  mountNimi(shell, false);
}
