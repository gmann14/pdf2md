// @vitest-environment node
import { describe, expect, it } from "vitest";
import { fixture } from "../../../eval/fixtures/generated";
import { blockKendallTau, kendallTau, meanPageNid, nid } from "../../../eval/metrics/text";
import { convert } from "./converter.js";

describe("nid", () => {
  it("is 1 for the same text, whatever the white space", () => {
    expect(nid("a b", "a  b")).toBe(1);
    expect(nid("", "")).toBe(1);
  });

  it("is 0.75 when two of four characters swap", () => {
    expect(nid("abcd", "abdc")).toBe(0.75);
  });

  it("falls to 0.67 when two columns are read row by row", () => {
    const colA = ["alpha one two three", "alpha four five six", "alpha seven eight nine"];
    const colB = ["beta one two three", "beta four five six", "beta seven eight nine"];
    const reference = [...colA, ...colB].join(" ");
    const interleaved = colA.map((line, i) => `${line} ${colB[i]}`).join(" ");
    expect(nid(reference, interleaved, "word")).toBeCloseTo(0.6667, 4);
    expect(nid(reference, interleaved, "char")).toBeCloseTo(0.6885, 4);
    expect(nid(reference, reference, "word")).toBe(1);
  });
});

describe("kendallTau", () => {
  it("scores order from -1 to 1", () => {
    expect(kendallTau([0, 1, 2, 3])).toBe(1);
    expect(kendallTau([0, 2, 1, 3])).toBeCloseTo(0.6667, 4);
    expect(kendallTau([3, 2, 1, 0])).toBe(-1);
    expect(kendallTau([5])).toBe(1);
  });
});

describe("blockKendallTau", () => {
  it("finds each block in the output and scores the order", () => {
    const blocks = ["Alpha block text.", "Beta block text.", "Gamma block text.", "Delta block text."];
    const swapped = "Alpha block text.\n\nGamma block text.\n\nBeta block text.\n\nDelta block text.";
    const result = blockKendallTau(blocks, swapped);
    expect(result.found).toBe(4);
    expect(result.total).toBe(4);
    expect(result.tau).toBeCloseTo(0.6667, 4);
  });

  it("scores a document in the right order as 1 when a block is repeated", () => {
    // Each repeat is found at its own place, not at the first one again.
    const blocks = ["Notes", "Alpha paragraph about boats.", "Notes", "Beta paragraph about trains."];
    expect(blockKendallTau(blocks, blocks.join("\n\n"))).toEqual({ tau: 1, found: 4, total: 4 });
    // A repeat that the output holds only once is not found a second time.
    expect(blockKendallTau(["Notes", "Alpha paragraph.", "Notes"], "Notes\n\nAlpha paragraph.")).toEqual({ tau: 1, found: 2, total: 3 });
  });

  it("reports blocks it cannot find", () => {
    expect(blockKendallTau(["Alpha block text.", "Missing block."], "Alpha block text.")).toEqual({ tau: 1, found: 1, total: 2 });
  });
});

describe("meanPageNid", () => {
  const page = Array.from({ length: 20 }, (_, i) => `w${i}`);
  it("skips pages with fewer than 20 reference words", () => {
    expect(meanPageNid([page, ["a", "b", "c"]], [page, []])).toEqual({ mean: 1, min: 1, scored: 1 });
    expect(meanPageNid([["a"]], [["a"]])).toEqual({ mean: 1, min: 1, scored: 0 });
  });
  it("is near 0 for a reversed page", () => {
    expect(meanPageNid([page], [[...page].reverse()]).mean).toBeCloseTo(0.05, 4);
  });
});

describe("reading order floors on generated fixtures", () => {
  async function wordNid(name: string): Promise<number> {
    const f = fixture(name);
    const result = await convert(f.pdf.slice());
    return nid(f.readingOrder.join(" "), result.markdown, "word");
  }

  it("two columns are read column by column", async () => {
    expect(await wordNid("two-columns")).toBeGreaterThanOrEqual(0.95);
  });

  // Known failing at 54b7fe4: NID is 0.6160, the three columns are interleaved.
  // Owner: Part 6 (reading order). When that is fixed this test "passes
  // unexpectedly" and Vitest fails it: change it.fails to it.
  it.fails("three columns are read column by column", async () => {
    expect(await wordNid("three-columns")).toBeGreaterThanOrEqual(0.95);
  });
});
