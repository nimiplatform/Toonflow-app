import axios from "axios";

const shipped = import.meta.glob("../../../../build/nodes/*.umd.js", { eager: true, query: "?url", import: "default" }) as Record<string, string>;
export const nodeAssets = Object.fromEntries(
  Object.entries(shipped).map(([file, url]) => [
    file
      .split("/")
      .pop()!
      .replace(/\.umd\.js$/, ""),
    url,
  ]),
);

/**
 * Route Axios browser requests through `window.fetch` so `@nimiplatform/app-shell`'s
 * `shell-preload.js` transparently forwards allowlisted `/api/*` workspace routes
 * over the PC `pc-app-tunnel` DataChannel (DC2).
 */
export function installWorkspaceTransport() {
  axios.defaults.adapter = "fetch";
}
