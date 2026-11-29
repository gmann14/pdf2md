// @vitest-environment node
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { convert } from "./converter.js";

const here = dirname(fileURLToPath(import.meta.url));
const corpusDir = resolve(here, "../../../test-corpus/real-pdfs");
const goldenDir = resolve(here, "../../../test-corpus/golden");

// To accept a change on purpose:
//   pnpm --filter @pdf2md/core exec vitest run --config vitest.corpus.config.ts src/golden.corpus.test.ts -u
// then read the diff of test-corpus/golden/ before committing it.

/** True when Vitest runs with `-u`. Read from Vitest's snapshot state; if that field goes away this is false. */
const updating = (): boolean =>
  (expect.getState() as unknown as { snapshotState?: { _updateSnapshot?: string } }).snapshotState?._updateSnapshot === "all";

describe("golden Markdown for the tracked corpus", () => {
  const files = readdirSync(corpusDir).filter((name) => name.endsWith(".pdf")).sort();

  it("covers all 28 tracked PDFs", () => {
    expect(files).toHaveLength(28);
  });

  for (const file of files) {
    it(`${file} converts to its golden file`, async () => {
      const bytes = readFileSync(resolve(corpusDir, file));
      const result = await convert(new Uint8Array(bytes).buffer);
      expect(result.status).not.toBe("failed");
      const golden = resolve(goldenDir, file.replace(/\.pdf$/, ".md"));
      // Outside CI, Vitest writes a missing snapshot file and passes. A deleted golden file must fail.
      if (!updating()) expect(existsSync(golden), `${golden} is missing: restore it, or write it with -u`).toBe(true);
      await expect(result.markdown).toMatchFileSnapshot(golden);
    });
  }
});
