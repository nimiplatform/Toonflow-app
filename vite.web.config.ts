import { resolve } from "node:path";
import { existsSync, readdirSync } from "@toonflow/file";
import { defineConfig, loadEnv, mergeConfig } from "vite";
import { nimiAppVitePlugin } from "@nimiplatform/app-tools/vite";
import toonflow from "./apps/web/vite.config.ts";

export default defineConfig(async (env) => {
  const root = import.meta.dirname;
  const base = await toonflow(env);
  const components = resolve(root, "apps/web/node_modules/element-plus/es/components");
  const styleEntries = env.command === "serve"
    ? readdirSync(components, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && existsSync(resolve(components, entry.name, "style/css.mjs")))
        .map((entry) => `element-plus/es/components/${entry.name}/style/css`)
    : [];
  const { proxy: _upstreamProxy, ...server } = base.server ?? {};
  return mergeConfig(
    { ...base, server },
    {
      root: resolve(root, "apps/web"),
      cacheDir: resolve(root, "apps/web/node_modules/.vite-toonflow-web"),
      optimizeDeps: {
        entries: ["src/mainWeb.ts", "src/main.ts", "src/**/*.vue"],
        include: ["element-plus/es", ...styleEntries],
      },
      plugins: [
        nimiAppVitePlugin({
          root,
          env: { ...loadEnv(env.mode, root, ""), ...process.env },
          credentialMode: "same-origin-cookie",
          release: env.mode === "web-release",
        }),
        {
          name: "toonflowHostedEntry",
          transformIndexHtml: {
            order: "pre",
            handler: (html: string) => html.replace("/src/main.ts", "/src/mainWeb.ts"),
          },
        },
      ],
      build: { outDir: resolve(root, "dist-web"), emptyOutDir: true },
    },
  );
});
