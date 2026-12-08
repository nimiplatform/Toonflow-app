import { createApp } from "vue";
import type { NimiShellElement } from "@nimiplatform/app-shell";
import { nimiRuntimeOnline, setNimiShell } from "../lib/nimiAi";
import nimiConnection from "../components/nimiConnection.vue";

export function mountNimi(shell: NimiShellElement, remote: boolean) {
  setNimiShell(shell, remote);
  const product = document.querySelector<HTMLElement>("#app")!;
  const controls = document.createElement("div");
  if (remote) document.body.classList.add("toonflowWeb");
  product.before(controls);
  const app = createApp(nimiConnection, { shell, remote });
  app.mount(controls);

  let mountedView: string | undefined;
  let disposeProduct: (() => void) | undefined;

  const changed = () => {
    const state = shell.snapshot;
    nimiRuntimeOnline.value = state.runtime.status === "connected";
    const view = remote
      ? state.webView?.viewKey
      : state.identity.status === "signed-in"
        ? state.identity.viewKey
        : undefined;
    if (mountedView && (view !== mountedView || product.hidden)) {
      product.hidden = true;
      disposeProduct?.();
      disposeProduct = undefined;
      if (view && state.runtime.status === "connected") window.location.reload();
      return;
    }
    if (view && !mountedView && state.runtime.status === "connected") {
      mountedView = view;
      void import("../main")
        .then(({ disposeCreationApp }) => {
          if (product.hidden) disposeCreationApp();
          else disposeProduct = disposeCreationApp;
        })
        .catch((error: unknown) => {
          if (!product.hidden) product.textContent = error instanceof Error ? error.message : String(error);
        });
    }
  };

  const onEvent = () => queueMicrotask(changed);
  shell.addEventListener("nimi:ready", onEvent);
  shell.addEventListener("nimi:state-change", onEvent);
  shell.addEventListener("nimi:scope-change", onEvent);
  onEvent();

  if (import.meta.hot) {
    import.meta.hot.dispose(() => {
      shell.removeEventListener("nimi:ready", onEvent);
      shell.removeEventListener("nimi:state-change", onEvent);
      shell.removeEventListener("nimi:scope-change", onEvent);
      disposeProduct?.();
      app.unmount();
      controls.remove();
    });
  }
}
