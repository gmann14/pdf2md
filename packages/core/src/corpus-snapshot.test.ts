// @vitest-environment node

import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { convert } from "./converter.js";

// RF-1: byte-for-byte output of the tracked corpus, as hashes.
// A refactor step must leave every hash unchanged. A behaviour change must
// review the Markdown diff, then refresh the hashes in the same commit with
//   UPDATE_CORPUS_SNAPSHOT=1 pnpm --filter @pdf2md/core exec vitest run src/corpus-snapshot.test.ts
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const corpusDir = resolve(repoRoot, "test-corpus/real-pdfs");
const snapshotPath = resolve(repoRoot, "test-corpus/corpus-snapshot.json");
// Git-ignored working copies, so a hash mismatch can be shown as a text diff.
const localDir = resolve(repoRoot, "test-corpus/.corpus-snapshot");
const update = process.env.UPDATE_CORPUS_SNAPSHOT === "1";

interface Entry {
  /** sha256 of `result.markdown` with default options. */
  markdown: string;
  /** sha256 of the JSON of pages, structured output and chunks with every output option on. */
  structured: string;
}
type Snapshot = Record<string, Entry>;

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

async function render(file: string): Promise<{ markdown: string; structured: string }> {
  const bytes = new Uint8Array(await readFile(resolve(corpusDir, file)));
  const plain = await convert(bytes);
  const full = await convert(bytes, {
    perPage: true,
    pageMarkers: "comment",
    outputFormat: "json",
    chunkBy: "heading",
    includeMetadata: true,
    yamlFrontMatter: true,
  });
  const structured = JSON.stringify(
    {
      status: full.status,
      codes: full.messages.map((m) => m.code),
      markdown: full.markdown,
      pages: full.pages,
      structured: full.structured,
      chunks: full.chunks,
      metadata: full.metadata,
    },
    null,
    2,
  );
  return { markdown: plain.markdown, structured };
}

const files = existsSync(corpusDir)
  ? (await readdir(corpusDir)).filter((f) => f.endsWith(".pdf")).sort()
  : [];
const committed: Snapshot = existsSync(snapshotPath)
  ? (JSON.parse(await readFile(snapshotPath, "utf-8")) as Snapshot)
  : {};
const next: Snapshot = {};

describe("corpus snapshot (RF-1)", () => {
  it("finds the tracked corpus", () => {
    expect(files.length).toBeGreaterThanOrEqual(28);
  });

  it.each(files)("%s output is unchanged", async (file) => {
    const { markdown, structured } = await render(file);
    const entry: Entry = { markdown: sha256(markdown), structured: sha256(structured) };
    next[file] = entry;
    const base = file.replace(/\.pdf$/, "");
    await mkdir(localDir, { recursive: true });
    if (update) {
      await writeFile(resolve(localDir, `${base}.md`), markdown);
      await writeFile(resolve(localDir, `${base}.json`), structured);
      return;
    }
    if (committed[file]?.markdown !== entry.markdown) {
      await writeFile(resolve(localDir, `${base}.actual.md`), markdown);
    }
    if (committed[file]?.structured !== entry.structured) {
      await writeFile(resolve(localDir, `${base}.actual.json`), structured);
    }
    expect(
      entry,
      `Output changed for ${file}. Compare test-corpus/.corpus-snapshot/${base}.md with ${base}.actual.md ` +
        `(and .json with .actual.json). If the change is intended, re-run with UPDATE_CORPUS_SNAPSHOT=1.`,
    ).toEqual(committed[file]);
  });

  it("has no stale entries, and writes the file in update mode", async () => {
    if (update) {
      await writeFile(snapshotPath, `${JSON.stringify(next, null, 2)}\n`);
      return;
    }
    expect(Object.keys(committed).sort()).toEqual(files);
  });
});
