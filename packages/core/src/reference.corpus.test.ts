// @vitest-environment node

import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import {
  BASELINE_PATH,
  compareToBaseline,
  loadCases,
  runReference,
  type ReferenceBaseline,
} from "../../../test-corpus/reference/run";

// Hand-checked reference tests (test-corpus/reference/). Runs with `pnpm test:fidelity`.
// Ratchet by test id: every test that passes in the baseline must still pass. After an intended improvement, refresh with
//   npx tsx --require ./test-corpus/node-polyfills.cjs test-corpus/reference/run.ts --update-baseline
describe("hand-checked reference tests", () => {
  it("still pass every test the committed baseline lists as passing", async () => {
    const baseline = JSON.parse(await readFile(BASELINE_PATH, "utf-8")) as ReferenceBaseline;
    const result = await runReference("pdf2md", await loadCases());
    expect(result.conversionErrors).toEqual({});
    const { ok, passed, minPassed, newlyFailing } = compareToBaseline(result, baseline);
    expect(newlyFailing).toEqual([]);
    expect(passed).toBeGreaterThanOrEqual(minPassed);
    expect(ok).toBe(true);
  });
});
