export const integrationId = "io.github.nimiplatform.toonflow-app.workspace.v1";
export const workspaceOperations = [
  ["toonflow.projects.list", "GET", "/api/workspaces/list"],
  ["toonflow.projects.check", "GET", "/api/workspaces/check"],
  ["toonflow.files.list", "GET", "/api/workspaces/files/list"],
  ["toonflow.files.read", "GET", "/api/workspaces/files/read"],
  ["toonflow.files.write", "PUT", "/api/workspaces/files/write"],
  ["toonflow.files.mkdir", "POST", "/api/workspaces/files/mkdir"],
  ["toonflow.files.copy", "POST", "/api/workspaces/files/copy"],
  ["toonflow.files.remove", "DELETE", "/api/workspaces/files/remove"],
  ["toonflow.files.rename", "POST", "/api/workspaces/files/rename"],
  ["toonflow.nodes.list", "GET", "/api/nodes/get"],
] as const;
export const chunkBytes = 96 * 1024;
export const maxTransferBytes = 100 * 1024 * 1024;
export type WorkspaceRequest = { params?: Record<string, string>; body?: string; upload?: string; binary?: boolean };
