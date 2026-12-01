import { createHash } from "node:crypto";
import path from "node:path";
import { readdir, readFile, writeAtomic } from "@toonflow/file";
const root = path.resolve(import.meta.dirname, "../build");
const hash = createHash("sha256");
for (const dir of ["nodes", "tools", "ext"]) {
  const files = await readdir(path.join(root, dir), { withFileTypes: true });
  for (const entry of files.filter((entry) => entry.isFile()).sort((a, b) => a.name.localeCompare(b.name, "en"))) {
    const bytes = await readFile(path.join(root, dir, entry.name));
    hash.update(JSON.stringify([dir, entry.name, bytes.length]));
    hash.update(bytes);
  }
}
await writeAtomic(path.join(root, "workspaceRevision.txt"), hash.digest("hex"));
