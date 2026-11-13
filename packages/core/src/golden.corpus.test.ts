// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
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
      await expect(result.markdown).toMatchFileSnapshot(resolve(goldenDir, file.replace(/\.pdf$/, ".md")));
    });
  }
});
