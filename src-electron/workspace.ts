import { bindModelCalls } from "./modelCalls.js";
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { asNimiError } from "@nimiplatform/sdk";
import type { NimiElectronAppBusinessServices } from "@nimiplatform/kit/shell/electron/main";

const activeWorkspaces = new Map<ChildProcess, { signal: AbortSignal; close: (timeoutMs?: number) => Promise<void> }>();
let exitHookRegistered = false;

function registerProcessExitCleanup(): void {
  if (exitHookRegistered) return;
  exitHookRegistered = true;
  process.once("exit", () => {
    for (const child of activeWorkspaces.keys()) {
      if (child.exitCode === null && child.signalCode === null) {
        try { child.kill(); } catch { /* already exited */ }
      }
    }
  });
}

function forceKillChildTree(child: ChildProcess): void {
  if (child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === "win32" && typeof child.pid === "number") {
    try {
      const taskkill = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe");
      const killer = spawn(taskkill, ["/PID", String(child.pid), "/T", "/F"], {
        windowsHide: true,
        stdio: "ignore",
      });
      killer.unref();
    } catch {
      /* fallback to child.kill below */
    }
    try { child.kill(); } catch { /* already exited */ }
    return;
  }
  try { child.kill("SIGKILL"); } catch { /* already exited */ }
}

export async function closeWorkspacesForSignal(signal: AbortSignal, timeoutMs = 1200): Promise<void> {
  const closers = [...activeWorkspaces.values()].filter((entry) => entry.signal === signal).map((entry) => entry.close);
  await Promise.allSettled(closers.map((close) => close(timeoutMs)));
}

export async function closeActiveWorkspaces(timeoutMs = 1200): Promise<void> {
  const closers = [...activeWorkspaces.values()].map((entry) => entry.close);
  await Promise.allSettled(closers.map((close) => close(timeoutMs)));
}

export async function openWorkspace(
  services: NimiElectronAppBusinessServices,
  profile: string,
  packaged: boolean,
  signal: AbortSignal,
  onExit?: () => void,
) {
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
  registerProcessExitCleanup();
  const child = spawn(executable, [source], {
    cwd: packaged ? resources : path.join(appRoot, "apps/server"),
    env,
    windowsHide: true,
    stdio: ["ignore", "inherit", "inherit", "ipc"],
    serialization: "json",
  });
  let closing: Promise<void> | undefined;
  const closeChild = (timeoutMs = 1200): Promise<void> => {
    if (child.exitCode !== null || child.signalCode !== null) {
      activeWorkspaces.delete(child);
      return Promise.resolve();
    }
    if (closing) return closing;
    closing = new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(graceTimer);
        if (forceTimer) clearTimeout(forceTimer);
        activeWorkspaces.delete(child);
        resolve();
      };
      let forceTimer: ReturnType<typeof setTimeout> | undefined;
      child.once("exit", done);
      child.once("error", done);
      const graceTimer = setTimeout(() => {
        forceKillChildTree(child);
        forceTimer = setTimeout(done, 300);
        forceTimer.unref();
      }, timeoutMs);
      graceTimer.unref();
      if (child.connected) {
        try { child.disconnect(); } catch { /* channel already closed */ }
      }
      if (process.platform !== "win32") {
        try { child.kill("SIGTERM"); } catch { /* already exited */ }
      }
    });
    return closing;
  };
  activeWorkspaces.set(child, { signal, close: closeChild });
  const onAbort = () => {
    void closeChild(1200);
  };
  signal.addEventListener("abort", onAbort, { once: true });
  child.once("exit", () => {
    signal.removeEventListener("abort", onAbort);
    activeWorkspaces.delete(child);
    onExit?.();
  });
  bindModelCalls(child, services, signal);
  return await new Promise<{ request(request: Request): Promise<Response>; close(timeoutMs?: number): Promise<void> }>((resolveReady, reject) => {
    let settled = false;
    const cleanupStartup = () => {
      signal.removeEventListener("abort", onStartupAbort);
      child.off("error", onStartupError);
      child.off("exit", onStartupExit);
      child.off("message", onStartupMessage);
    };
    const failStartup = (error: Error) => {
      if (settled) return;
      settled = true;
      cleanupStartup();
      void closeChild(1200);
      reject(error);
    };
    const onStartupAbort = () => failStartup(new Error("Toonflow workspace aborted"));
    const onStartupError = (cause: Error) => failStartup(cause);
    const onStartupExit = (code: number | null, reason: NodeJS.Signals | null) =>
      failStartup(new Error(`Toonflow workspace stopped (${code ?? reason})`));
    const onStartupMessage = (message: unknown) => {
      if (settled) return;
      const port = (message as { port?: number }).port;
      if (!Number.isInteger(port) || !port || port < 1 || port > 65535) {
        failStartup(new Error("Invalid Toonflow workspace address"));
        return;
      }
      settled = true;
      cleanupStartup();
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
    };
    signal.addEventListener("abort", onStartupAbort, { once: true });
    child.once("error", onStartupError);
    child.once("exit", onStartupExit);
    child.once("message", onStartupMessage);
    if (signal.aborted) {
      onStartupAbort();
      return;
    }
    child.send({ secret, dataDirectory, resources }, (error) => {
      if (error) failStartup(error);
    });
  });
}
