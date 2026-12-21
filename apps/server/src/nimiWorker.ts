import { setRuntimeHost } from "./lib/platform";
import { readFile } from "@toonflow/file";
import express from "express";
import { resolve } from "node:path";
import { createApp } from "./app";
import product from "../../../package.json" with { type: "json" };

setRuntimeHost("nimi");
if (!process.send) throw new Error("Toonflow requires its Nimi app host");
let server: ReturnType<express.Express["listen"]> | undefined;
let shuttingDown = false;
const shutdown = () => {
  if (shuttingDown) return;
  shuttingDown = true;
  if (!server) {
    process.exit(0);
    return;
  }
  const timer = setTimeout(() => process.exit(0), 1000);
  timer.unref();
  server.close(() => {
    clearTimeout(timer);
    process.exit(0);
  });
  server.closeAllConnections?.();
};
process.once("disconnect", shutdown);
process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
process.once("message", async (input: { dataDirectory: string; resources: string; secret: string }) => {
  try {
    const assets = input.resources;
    const business = await createApp({
      dataDirectory: input.dataDirectory,
      webRoot: resolve(assets, "web"),
      appVersion: product.version,
      pluginRevision: (await readFile(resolve(assets, "workspaceRevision.txt"), "utf8")).trim(),
      toolsRoot: resolve(assets, "tools"),
      nodesRoot: resolve(assets, "nodes"),
      extRoot: resolve(assets, "ext"),
      skillsRoot: resolve(assets, "skills"),
    });
    if (shuttingDown) return;
    const app = express();
    app.use((req, res, next) => {
      if (req.get("x-toonflow-worker") !== input.secret) {
        res.sendStatus(403);
        return;
      }
      if (/^\/api\/(?:providers|localModels)(?:\/|$)/u.test(req.path)) {
        res.status(409).json({ code: 409, message: "请在 Nimi 中配置和运行模型" });
        return;
      }
      next();
    });
    app.use(business);
    server = app.listen(0, "127.0.0.1", () => {
      if (shuttingDown) {
        shutdown();
        return;
      }
      const address = server?.address();
      if (address && typeof address === "object" && process.connected) process.send!({ port: address.port });
    });
  } catch (cause) {
    console.error(cause);
    process.exit(1);
  }
});
