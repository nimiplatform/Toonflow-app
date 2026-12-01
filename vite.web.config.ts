import { resolve } from "node:path";
import { defineConfig, loadEnv, mergeConfig } from "vite";
import { nimiWebViteConfig } from "@nimiplatform/app-tools/web";
import toonflow from "./apps/web/vite.config.ts";

export default defineConfig(async (env) => {
  const root = import.meta.dirname;
  const base = await toonflow(env);
  const { proxy: _upstreamProxy, ...server } = base.server ?? {};
  return mergeConfig(
    mergeConfig(
      { ...base, server },
      {
        root: resolve(root, "apps/web"),
        plugins: [
          {
            name: "toonflowHostedEntry",
            transformIndexHtml: { order: "pre", handler: (html: string) => html.replace("/src/main.ts", "/src/mainWeb.ts") },
          },
        ],
        build: { outDir: resolve(root, "dist-web"), emptyOutDir: true },
      },
    ),
    nimiWebViteConfig({
      root,
      env: { ...loadEnv(env.mode, root, ""), ...process.env },
      credentialMode: "same-origin-cookie",
      serve: env.command === "serve",
      release: env.mode === "web-release",
    }),
  );
});
