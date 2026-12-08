import { bindModelCalls } from "./modelCalls.js";
import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { asNimiError } from "@nimiplatform/sdk";
import type { NimiElectronAppBusinessServices } from "@nimiplatform/kit/shell/electron/main";

export async function openWorkspace(services: NimiElectronAppBusinessServices, profile: string, packaged: boolean, signal: AbortSignal) {
  const record = "toonflow/workspace.json";
  const stored = await services.storage.readJson(record).catch((cause: unknown) => {
    if (!["APP_STORAGE_ENTRY_NOT_FOUND", "NOT_FOUND", "not-found"].includes(asNimiError(cause).reasonCode)) throw cause;
    return { value: null };
  });
  let partition: string;
  if (stored.value === null) {
    partition = randomUUID();
    signal.throwIfAborted();
    await services.storage.writeJson(record, { partition });
  } else {
    const value = stored.value as { partition?: unknown };
    if (typeof value.partition !== "string" || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u.test(value.partition))
      throw new Error("Invalid Toonflow workspace reference");
    partition = value.partition;
  }
  const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const resources = packaged ? path.join(process.resourcesPath, "toonflow") : path.join(appRoot, "build");
  const dataDirectory = path.join(profile, "projects", partition);
  await mkdir(dataDirectory, { recursive: true });
  const binary = process.platform === "win32" ? "bun.exe" : "bun";
  const require = createRequire(import.meta.url);
  const executable = packaged ? path.join(resources, binary) : path.join(path.dirname(require.resolve("bun/package.json")), "bin", binary);
  const source = packaged ? path.join(resources, "server", "nimiWorker.js") : path.join(appRoot, "apps/server/src/nimiWorker.ts");
  const secret = randomBytes(32).toString("hex");
  const env: NodeJS.ProcessEnv = { LANG: "C.UTF-8", NODE_ENV: "production" };
  for (const key of ["SystemRoot", "WINDIR", "PATH", "TEMP", "TMP", "TMPDIR", "HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA"]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  signal.throwIfAborted();
  const child = spawn(executable, [source], {
    cwd: packaged ? resources : path.join(appRoot, "apps/server"),
    env,
    windowsHide: true,
    stdio: ["ignore", "inherit", "inherit", "ipc"],
    serialization: "json",
    signal,
  });
  const closeChild = (timeoutMs = 1500): Promise<void> => {
    if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
    return new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      };
      child.once("exit", done);
      child.once("error", done);
      const timer = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) {
          try { child.kill("SIGKILL"); } catch { /* already exited */ }
        }
        done();
      }, timeoutMs);
      timer.unref();
      try {
        child.kill();
      } catch {
        done();
      }
    });
  };
  bindModelCalls(child, services, signal);
  return await new Promise<{ request(request: Request): Promise<Response>; close(timeoutMs?: number): Promise<void> }>((resolveReady, reject) => {
    child.once("error", reject);
    child.once("exit", (code, reason) => reject(new Error(`Toonflow workspace stopped (${code ?? reason})`)));
    child.once("message", (message) => {
      const port = (message as { port?: number }).port;
      if (!Number.isInteger(port) || !port || port < 1 || port > 65535) {
        child.kill();
        reject(new Error("Invalid Toonflow workspace address"));
        return;
      }
      const origin = "http://127.0.0.1:" + port;
      resolveReady({
        close: closeChild,
        async request(request) {
          const url = new URL(request.url);
          const headers = new Headers();
          for (const name of ["content-type", "range", "accept-language", "x-toonflow-workspace", "if-match", "x-toonflow-settings-revision"]) {
            const value = request.headers.get(name);
            if (value !== null) headers.set(name, value);
          }
          headers.set("x-toonflow-worker", secret);
          headers.set("origin", origin);
          const result = await fetch(origin + url.pathname + url.search, {
            method: request.method,
            headers,
            body: request.method === "GET" || request.method === "HEAD" ? undefined : request.body,
            duplex: "half",
            redirect: "error",
            signal: AbortSignal.any([signal, request.signal]),
          } as RequestInit);
          const outputHeaders = new Headers(result.headers);
          outputHeaders.delete("access-control-allow-origin");
          outputHeaders.delete("set-cookie");
          return new Response(result.body, { status: result.status, headers: outputHeaders });
        },
      });
    });
    child.send({ secret, dataDirectory, resources });
  });
}
