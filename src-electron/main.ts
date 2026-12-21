import path from 'node:path';
import { existsSync } from 'node:fs';
import type {
  NimiElectronAppBusinessServices,
  NimiElectronLocalAppTunnelProxy,
  RegisteredNimiElectronAppBridge,
} from '@nimiplatform/kit/shell/electron/main';
import { closeActiveWorkspaces, closeWorkspacesForSignal, openWorkspace } from './workspace.js';
import {
  TOONFLOW_TUNNEL_ROUTES,
  createTunnelWorkspaceForwarder,
  type TunnelWorkspaceForwarder,
} from './tunnelBridge.js';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { app, BrowserWindow, ipcMain, Menu, protocol, session, webContents } from 'electron';
import { configureNimiElectronAppHostProfile } from '@nimiplatform/kit/shell/electron/host-profile';

declare const __NIMI_ELECTRON_PRODUCTION__: boolean;

// Bind user data, session data and temp to the Host profile Nimi Desktop
// prepared under the selected data root, before any session or window and
// before the rest of Kit loads: a module that failed to load first would
// leave Electron on its default paths in the OS user's profile.
try {
  configureNimiElectronAppHostProfile(app);
} catch (error) {
  process.stderr.write(`[nimi-app-host-profile] ${error instanceof Error ? error.message : String(error)}\n`);
  app.exit(78);
  throw error;
}

const {
  createNimiElectronAppChromeHost,
  isAllowedElectronRendererUrl,
  registerNimiElectronAppAssetProtocolScheme,
  registerNimiElectronAppBridge,
} = await import('@nimiplatform/kit/shell/electron/main');

const APP_ID = 'io.github.nimiplatform.toonflow-app';
const NATIVE_BUNDLE_IDENTIFIER = 'ai.nimi.apps.io.github.nimiplatform.toonflow-app';
const IS_PRODUCTION_BUNDLE = typeof __NIMI_ELECTRON_PRODUCTION__ !== 'undefined'
  && __NIMI_ELECTRON_PRODUCTION__;
const currentDir = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(currentDir, '..');
const appIconPath = path.join(currentDir, process.platform === 'win32' ? 'app-icon.ico' : process.platform === 'darwin' ? 'app-icon-macos.png' : 'app-icon.png');
if (IS_PRODUCTION_BUNDLE && !existsSync(appIconPath)) throw new Error('Packaged App icon is missing.');
const windowIcon = existsSync(appIconPath) ? appIconPath : undefined;
const preloadPath = path.join(currentDir, 'preload.cjs');
const productionRendererUrl = 'http://toonflow.localhost/';
const developmentRendererUrl = readDevelopmentRendererUrl();
const rendererUrl = developmentRendererUrl || productionRendererUrl;
const allowedRendererUrls = [rendererUrl];
let resettingRenderer = false;
let quitting = false;
let quitCleanupDone = false;
let quitCleanupInFlight = false;
let sessionGeneration = 0;
let bridge: RegisteredNimiElectronAppBridge | undefined;
let attached: NimiElectronAppBusinessServices | undefined;
let lifetime = new AbortController();
let workspace: ReturnType<typeof openWorkspace> | undefined;
let tunnelForwarder: TunnelWorkspaceForwarder | undefined;
let tunnelProxy: NimiElectronLocalAppTunnelProxy | undefined;
const pendingDetaches = new Set<Promise<void>>();

function ensureWorkspace(
  services: NimiElectronAppBusinessServices,
  signal: AbortSignal,
): ReturnType<typeof openWorkspace> {
  if (!workspace) {
    const opening = openWorkspace(services, app.getPath('userData'), IS_PRODUCTION_BUNDLE, signal, () => {
      if (workspace === opening) workspace = undefined;
    });
    opening.catch(() => {
      if (workspace === opening) workspace = undefined;
    });
    workspace = opening;
  }
  return workspace;
}

function detach(): Promise<void> {
  sessionGeneration += 1;
  const closingProxy = tunnelProxy;
  tunnelProxy = undefined;
  const closingForwarder = tunnelForwarder;
  tunnelForwarder = undefined;
  const closingWorkspace = workspace;
  workspace = undefined;
  const closingLifetime = lifetime;
  attached = undefined;
  lifetime = new AbortController();

  const cleanup = (async () => {
    await closingProxy?.close().catch(() => undefined);
    await closingForwarder?.close().catch(() => undefined);
    closingLifetime.abort();
    await closingWorkspace?.then((handle) => handle.close(), () => undefined).catch(() => undefined);
    await closeWorkspacesForSignal(closingLifetime.signal);
  })().finally(() => {
    pendingDetaches.delete(cleanup);
  });
  pendingDetaches.add(cleanup);
  return cleanup;
}

app.setName('Toonflow');
if (process.platform === 'win32') {
  app.setAppUserModelId(IS_PRODUCTION_BUNDLE ? NATIVE_BUNDLE_IDENTIFIER : `ai.nimi.dev.apps.${APP_ID}`);
}
const chromeHost = createNimiElectronAppChromeHost({
  metadata: { name: 'Toonflow', version: app.getVersion() },
  allowedRendererUrls,
  app,
  menu: {
    buildFromTemplate: (template) => Menu.buildFromTemplate(template as Electron.MenuItemConstructorOptions[]),
    setApplicationMenu: (menu) => Menu.setApplicationMenu(menu as Electron.Menu | null),
  },
});
registerNimiElectronAppAssetProtocolScheme(protocol);

void app.whenReady().then(async () => {
  if (process.platform === 'darwin' && !IS_PRODUCTION_BUNDLE && windowIcon) app.dock?.setIcon(windowIcon);

  const activeBridge = registerNimiElectronAppBridge({
    chromeHost,
    appId: APP_ID,
    allowedRendererUrls,
    assetMediaPlatform: { protocol, webRequest: session.defaultSession.webRequest, webContents },
    ipcMain,
    onSessionReady: (services) => {
      attached = services;
      const generation = sessionGeneration;
      const signal = lifetime.signal;
      void startTunnelForActiveSession(generation, services, signal).catch((error: unknown) => {
        if (quitting || generation !== sessionGeneration) return;
        process.stderr.write(`[toonflow-tunnel] ${error instanceof Error ? error.message : String(error)}\n`);
      });
    },
    onSessionInvalidated: () => {
      void detach();
      resetAccountScopedRenderer();
    },
  });
  bridge = activeBridge;

  async function startTunnelForActiveSession(
    generation: number,
    services: NimiElectronAppBusinessServices,
    signal: AbortSignal,
  ): Promise<void> {
    const previousProxy = tunnelProxy;
    tunnelProxy = undefined;
    await previousProxy?.close().catch(() => undefined);

    const previousForwarder = tunnelForwarder;
    tunnelForwarder = undefined;
    await previousForwarder?.close().catch(() => undefined);

    if (quitting || generation !== sessionGeneration || signal.aborted) return;

    const forwarder = await createTunnelWorkspaceForwarder({
      routes: TOONFLOW_TUNNEL_ROUTES,
      dispatch: async (req) => {
        signal.throwIfAborted();
        return (await ensureWorkspace(services, signal)).request(req);
      },
    });
    if (quitting || generation !== sessionGeneration || signal.aborted) {
      await forwarder.close().catch(() => undefined);
      return;
    }
    tunnelForwarder = forwarder;
    try {
      const proxy = await activeBridge.startLocalAppTunnel({
        baseUrl: forwarder.baseUrl,
        routes: TOONFLOW_TUNNEL_ROUTES,
        locationPolicy: 'strip',
        onClosed: () => {
          if (tunnelProxy === proxy) tunnelProxy = undefined;
          if (tunnelForwarder === forwarder) {
            tunnelForwarder = undefined;
            void forwarder.close().catch(() => undefined);
          }
        },
      });
      if (quitting || generation !== sessionGeneration || signal.aborted) {
        await proxy.close().catch(() => undefined);
        await forwarder.close().catch(() => undefined);
        return;
      }
      tunnelProxy = proxy;
    } catch (error) {
      if (tunnelForwarder === forwarder) tunnelForwarder = undefined;
      await forwarder.close().catch(() => undefined);
      throw error;
    }
  }

  const origin = new URL(rendererUrl).origin;
  protocol.handle('http', async (request) => {
    const url = new URL(request.url);
    if (url.origin !== origin) return session.defaultSession.fetch(request, { bypassCustomProtocolHandlers: true });
    if (url.pathname.startsWith('/api/')) {
      if (!attached || (!request.referrer && !request.headers.has('origin'))
        || (request.referrer && new URL(request.referrer).origin !== origin)
        || (request.headers.has('origin') && request.headers.get('origin') !== origin)) return new Response(null, { status: 403 });
      try {
        return await (await ensureWorkspace(attached, lifetime.signal)).request(request);
      } catch (cause) {
        return Response.json({ code: 503, message: cause instanceof Error ? cause.message : String(cause) }, { status: 503 });
      }
    }
    if (developmentRendererUrl) return session.defaultSession.fetch(request, { bypassCustomProtocolHandlers: true });
    const root = path.join(appRoot, 'dist');
    const file = path.resolve(root, '.' + decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname));
    if (!file.startsWith(root + path.sep)) return new Response(null, { status: 403 });
    return session.defaultSession.fetch(pathToFileURL(file).href);
  });
  await createMainWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) void createMainWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' && !resettingRenderer && BrowserWindow.getAllWindows().length === 0) app.quit();
});
app.on('before-quit', (event) => {
  if (quitCleanupDone) return;
  event.preventDefault();
  if (quitCleanupInFlight) return;
  quitCleanupInFlight = true;
  quitting = true;
  void (async () => {
    try {
      await detach();
      await Promise.allSettled([...pendingDetaches]);
      await closeActiveWorkspaces();
      const activeBridge = bridge;
      bridge = undefined;
      activeBridge?.unregister();
    } finally {
      quitCleanupDone = true;
      app.quit();
    }
  })();
});

// A revoked/account-changed scope must not leave renderer timers or queued
// promises alive to use the rebound Host. This does not run on normal renewal.
function resetAccountScopedRenderer(): void {
  const windows = BrowserWindow.getAllWindows();
  if (quitting || windows.length === 0) return;
  resettingRenderer = true;
  try {
    for (const window of windows) window.destroy();
    void createMainWindow().catch((error: unknown) => {
      process.stderr.write(`[nimi-app-session-reset] ${error instanceof Error ? error.message : String(error)}\n`);
    });
  } finally {
    resettingRenderer = false;
  }
}

async function createMainWindow(): Promise<void> {
  const window = new BrowserWindow({
    width: 1180,
    height: 780,
    minWidth: 360,
    minHeight: 560,
    title: 'Toonflow',
    icon: windowIcon,
    autoHideMenuBar: true,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  chromeHost.bindWindow(window);
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, url) => {
    if (!isAllowedElectronRendererUrl(url, allowedRendererUrls)) event.preventDefault();
  });
  try {
    await window.loadURL(rendererUrl);
  } catch (error) {
    if (!window.isDestroyed()) throw error;
  }
}

function readDevelopmentRendererUrl(): string {
  const flag = '--nimi-dev-renderer-url';
  const prefix = '--nimi-dev-renderer-url=';
  const hasDevelopmentRendererArgument = process.argv.some((value) => value === flag || value.startsWith(prefix));
  if (IS_PRODUCTION_BUNDLE && hasDevelopmentRendererArgument) {
    throw new Error('The production Electron bundle rejects --nimi-dev-renderer-url.');
  }
  if (process.argv.includes(flag)) throw new Error('Nimi development renderer URL is missing.');
  const values = process.argv.filter((value) => value.startsWith(prefix));
  if (values.length === 0) return '';
  if (values.length !== 1) throw new Error('Nimi development renderer URL must be singular.');
  const selected = values[0];
  if (!selected) throw new Error('Nimi development renderer URL is missing.');
  const raw = selected.slice(prefix.length);
  const parsed = new URL(raw);
  if (
    parsed.protocol !== 'http:'
    || !['127.0.0.1', 'localhost', '[::1]', '::1'].includes(parsed.hostname.toLowerCase())
    || !parsed.port
    || parsed.username
    || parsed.password
    || (parsed.pathname !== '/' && parsed.pathname !== '')
    || parsed.search
    || parsed.hash
  ) {
    throw new Error('Nimi development renderer URL must be exact loopback.');
  }
  return parsed.origin;
}
