import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { basename } from "node:path";
import { defineConfig } from "vite";
import { parseAppManifestV2, projectShellBootstrapFromManifest } from "@nimiplatform/app-tools/vite";
import vue from "@vitejs/plugin-vue";
import components from "unplugin-vue-components/vite";
import { ElementPlusResolver } from "unplugin-vue-components/resolvers";
import product from "../../package.json" with { type: "json" };
import postcssConfig from "../../postcss.config.ts";
import { i18nPlugin } from "@toonflow/i18n/vite";

const serverOrigin = `http://127.0.0.1:${process.env.TOONFLOW_SERVER_PORT || 3000}`;

export default defineConfig(({ command, mode }) => {
  const desktopBootstrap = mode === "nimi-desktop"
    ? projectShellBootstrapFromManifest(
        parseAppManifestV2(readFileSync(new URL("../../nimi.app.yaml", import.meta.url), "utf8")),
        { carrier: "native" },
      )
    : undefined;
  return {
  base: mode === "nimi-desktop" ? "./" : "/",
  css: { postcss: postcssConfig },
  define: {
    "import.meta.env.appVersion": JSON.stringify(process.env.appVersion ?? product.version),
    ...(desktopBootstrap ? { __NIMI_APP_SHELL_BOOTSTRAP__: JSON.stringify(desktopBootstrap) } : {}),
  },
  server: {
    proxy: mode === "nimi-desktop" ? undefined : {
      "/mcp": { target: serverOrigin, changeOrigin: false },
      "/a2a": { target: serverOrigin, changeOrigin: false },
      "/api": {
        target: serverOrigin,
        changeOrigin: false,
        configure(proxy) {
          proxy.on("proxyReq", (request, incoming) => {
            request.setHeader("x-toonflow-local-client", ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(incoming.socket.remoteAddress ?? "") ? "1" : "0");
          });
        },
      },
    },
  },
  resolve: {
    alias: [
      { find: "@", replacement: fileURLToPath(new URL("./src", import.meta.url)) },
      { find: /^shiki$/, replacement: fileURLToPath(new URL("./src/lib/shiki.ts", import.meta.url)) },
    ],
  },
  build: {
    outDir: "../../build/web",
    emptyOutDir: true,
  },
  plugins: [
    ...(mode === "nimi-desktop" ? [{
      name: "toonflowDesktopEntry",
      transformIndexHtml: { order: "pre" as const, handler: (html: string) => html.replace("/src/main.ts", "/src/main.desktop.ts") },
    }] : []),
    {
      name: "externalDependencySourcemaps",
      apply: "serve",
      enforce: "post",
      transform(code, id) {
        if (this.environment.mode !== "dev" || this.environment.config.consumer !== "client"
          || !this.environment.depsOptimizer?.isOptimizedDepFile(id)) return;
        // ACT: Vite 8 的大型内联映射会卡死 Edge DevTools；复用现有 .map 路由，上游修复后移除。
        return { code: `${code}\n//# sourceMappingURL=${basename(id.split("?")[0])}.map`, map: { mappings: "" } };
      },
    },
    i18nPlugin(),
    vue({
      template: {
        compilerOptions: {
          isCustomElement: (tag) => tag.startsWith("nimi-"),
        },
      },
    }),
    components({
      globsExclude: ["src/components/settings/panels/**/*Dialog.vue"],
      // ACT: 声明由开发服务生成，避免 dev 与 build 并行抢写同一源码文件。
      dts: command === "serve" ? "src/types/components.d.ts" : false,
      resolvers: [
        ElementPlusResolver(),
        (name) => {
          if (name.startsWith("Icon")) return { name, from: "@tabler/icons-vue" };
        },
      ],
    }),
  ],
  };
});
