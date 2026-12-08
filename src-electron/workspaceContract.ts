export type ManifestTunnelRouteEntry = Readonly<{
  path: string;
  methods: readonly string[];
  kind: "http";
}>;

/**
 * Canonical pc-app-tunnel route allowlist for Toonflow.
 * Must stay 1:1 with `remote_access.routes` in `nimi.app.yaml`.
 */
export const TOONFLOW_MANIFEST_TUNNEL_ROUTES: readonly ManifestTunnelRouteEntry[] = Object.freeze([
  { path: "/api/workspaces/list", methods: ["GET"], kind: "http" },
  { path: "/api/workspaces/check", methods: ["GET"], kind: "http" },
  { path: "/api/workspaces/files/list", methods: ["GET"], kind: "http" },
  { path: "/api/workspaces/files/read", methods: ["GET"], kind: "http" },
  { path: "/api/workspaces/files/write", methods: ["PUT"], kind: "http" },
  { path: "/api/workspaces/files/mkdir", methods: ["POST"], kind: "http" },
  { path: "/api/workspaces/files/copy", methods: ["POST"], kind: "http" },
  { path: "/api/workspaces/files/remove", methods: ["DELETE"], kind: "http" },
  { path: "/api/workspaces/files/rename", methods: ["POST"], kind: "http" },
  { path: "/api/nodes/get", methods: ["GET"], kind: "http" },
]);
