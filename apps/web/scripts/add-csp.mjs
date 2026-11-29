import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { addCspMeta } from "./csp.mjs";

const outDir = join(dirname(fileURLToPath(import.meta.url)), "..", "out");
if (!existsSync(outDir)) throw new Error(`add-csp: ${outDir} does not exist. Run next build first.`);

let pages = 0;
for (const entry of readdirSync(outDir, { recursive: true, withFileTypes: true })) {
  if (!entry.isFile() || !entry.name.endsWith(".html")) continue;
  const file = join(entry.parentPath, entry.name);
  writeFileSync(file, addCspMeta(readFileSync(file, "utf8")));
  pages += 1;
}
if (pages === 0) throw new Error(`add-csp: no HTML files found in ${outDir}`);
console.log(`add-csp: wrote a Content-Security-Policy into ${pages} pages`);
