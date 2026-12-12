import { imageAnalysis } from "@/lib/nimiImageAnalysis";
import * as nimiMedia from "@/lib/nimiMedia";
import { createApp, watch, type App } from "vue";
import { invalidateNodeModels } from "@toonflow/nodes-scaffold/nodeAi";
import { nimiShell, modelSlots, nimiRuntimeOnline, listNimiTextModels, generateNimiText } from "@/lib/nimiAi";
import { createPinia } from "pinia";
import { createPersistedState } from "pinia-plugin-persistedstate";
import type { UserSession } from "@toonflow/multi-tenant-user-web/types";
import { actualPlatform } from "@/lib/platform";
import { pluginServerKey } from "@toonflow/plugin-server/vue";
import { createPluginServerHost } from "@/lib/pluginServer";

export async function createCreationApp(session?: UserSession): Promise<App<Element>> {
  // ACT: 创作端的模块会注册设备轮询和 MCP 等能力；确认身份后才加载，登录页不接触全局设置。
  const [
    { default: appRoot }, { default: router }, { loadSettings, settingsStorage, multiTenantEnabled }, { registerLanguage },
    { registerAnonymousData }, { registerDownloads }, { registerDesktopProtocol }, { registerDesktopAutoUpdate },
  ] = await Promise.all([
    import("@/App.vue"), import("@/router"), import("@/stores/settings"), import("@/lib/i18n"),
    import("@/lib/anonymousData"), import("@/lib/saveFile"), import("@/lib/desktopProtocol"), import("@/stores/desktopUpdate"),
  ]);
  await loadSettings();
  const app = createApp(appRoot);
  const shell = nimiShell;
  if (shell) {
    app.provide("nimiNodeAi", { online: nimiRuntimeOnline, models: listNimiTextModels, generate: generateNimiText, ...nimiMedia });
    app.provide("nimiImageAnalysis", imageAnalysis);
    const refresh = (event: Event) => {
      const { slotId } = (event as CustomEvent<{ slotId: string }>).detail;
      if (slotId === modelSlots.handPose || slotId === modelSlots.normalMap) imageAnalysis.revision.value++;
      if (slotId === modelSlots.text) invalidateNodeModels("language");
      if (slotId === modelSlots.image || slotId === modelSlots.video || slotId === modelSlots.audio) invalidateNodeModels("media");
    };
    shell.addEventListener("nimi:slot-change", refresh);
    const refreshScope = () => {
      invalidateNodeModels("language");
      invalidateNodeModels("media");
      imageAnalysis.revision.value++;
    };
    shell.addEventListener("nimi:scope-change", refreshScope);
    app.onUnmount(() => {
      shell.removeEventListener("nimi:slot-change", refresh);
      shell.removeEventListener("nimi:scope-change", refreshScope);
    });
  }
  const pluginServer = createPluginServerHost();
  app.provide(pluginServerKey, pluginServer.createServer);
  app.onUnmount(pluginServer.dispose);
  app.onUnmount(registerLanguage());
  app.use(createPinia().use(createPersistedState({ storage: settingsStorage })));
  app.use(router);
  await router.isReady();
  if (session?.user?.role !== "user") app.onUnmount(registerAnonymousData());
  app.onUnmount(registerDownloads());
  if (!session?.publicWeb) app.onUnmount(watch(multiTenantEnabled, enabled => { if (enabled) window.location.reload(); }));
  if (actualPlatform.isLocalDesktop && !session?.publicWeb) {
    app.onUnmount(registerDesktopProtocol());
    app.onUnmount(registerDesktopAutoUpdate());
  }
  return app;
}
