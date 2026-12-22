import type { NimiShellElement } from "@nimiplatform/app-shell";
import { nimiRuntimeOnline, setNimiShell } from "../lib/nimiAi";

export function mountNimi(shell: NimiShellElement, remote: boolean) {
  setNimiShell(shell, remote);
  const product = document.querySelector<HTMLElement>("#app")!;

  let mountedView: string | undefined;
  let disposeProduct: (() => void) | undefined;

  const onEvent = () => {
    const { revoked, view } = shell.snapshot;
    const viewKey = revoked ? undefined : view?.viewKey;
    const online = !revoked && !!view?.scope && !view.scope.signal.aborted;
    nimiRuntimeOnline.value = online;
    if (mountedView && (viewKey !== mountedView || product.hidden)) {
      product.hidden = true;
      disposeProduct?.();
      disposeProduct = undefined;
      if (online) window.location.reload();
      return;
    }
    if (viewKey && !mountedView && online) {
      mountedView = viewKey;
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
    });
  }
}
