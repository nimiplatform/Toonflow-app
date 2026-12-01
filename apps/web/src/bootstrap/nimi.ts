import { createApp } from "vue";
import type { NimiAppSession } from "@nimiplatform/kit/core/app-session";
import { setNimiSession } from "../lib/nimiAi";
import nimiConnection from "../components/nimiConnection.vue";

export function mountNimi(session: NimiAppSession, configure?: () => Promise<void>) {
  setNimiSession(session);
  const product = document.querySelector<HTMLElement>("#app")!;
  const controls = document.createElement("div");
  product.before(controls);
  const app = createApp(nimiConnection, { session, configure });
  app.mount(controls);
  let mountedView: string | undefined;
  const changed = () => {
    const state = session.getSnapshot();
    const view = state.webView?.viewKey ?? (state.identity.status === "signed-in" ? state.identity.viewKey : undefined);
    if (mountedView && mountedView !== view) {
      product.hidden = true;
      window.location.reload();
      return;
    }
    if (view && !mountedView && state.runtime.status === "connected") {
      mountedView = view;
      void import("../main").catch((error: unknown) => {
        product.textContent = error instanceof Error ? error.message : String(error);
      });
    }
  };
  const unsubscribe = session.subscribe(changed);
  void session.start();
  if (import.meta.hot)
    import.meta.hot.dispose(() => {
      unsubscribe();
      app.unmount();
      controls.remove();
      session.dispose();
    });
}
