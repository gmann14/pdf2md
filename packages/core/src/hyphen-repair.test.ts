// @vitest-environment node
import { describe, expect, it } from "vitest";
import { convert } from "./converter.js";
import { buildHyphenVocabulary, lineEndHyphen } from "./detection.js";
import { bestRatio, scalingRatio } from "./testing/scaling.js";
import { makePdf } from "./testing/make-pdf.js";

/** One page, one PDF line per string, 14pt apart. Returns the Markdown. */
async function markdownOf(lines: string[]): Promise<string> {
  const pdf = makePdf({
    pages: [lines.map((text, i) => ({ text, x: 72, y: 700 - i * 14, size: 11 }))],
  });
  const result = await convert(pdf);
  return result.markdown;
}

describe("hyphen repair keeps real hyphens", () => {
  it("keeps a suspended hyphen in the middle of a line", async () => {
    const md = await markdownOf([
      "Care in low- and middle-income countries improved over the decade, and pre- or post-test scores rose.",
    ]);
    expect(md).toContain("low- and middle-income");
    expect(md).toContain("pre- or post-test");
  });

  it("keeps a suspended hyphen at the end of a line", async () => {
    const md = await markdownOf([
      "Care in low-",
      "and middle-income countries improved over the decade. Results for short-",
      "to long-term follow up were also good.",
    ]);
    expect(md).toContain("low- and middle-income");
    expect(md).toContain("short- to long-term");
  });

  it("keeps the hyphens of a compound that breaks after a hyphen", async () => {
    const md = await markdownOf([
      "The team built a state-of-the-",
      "art system that was fast and robust in use.",
    ]);
    expect(md).toContain("state-of-the-art");
  });

  it("still removes the hyphen of a word the typesetter split", async () => {
    const md = await markdownOf([
      "The old code was changed and the conver-",
      "sion finished before the end of the day.",
    ]);
    expect(md).toContain("conversion");
    expect(md).not.toContain("conver-");
  });

  it("repairs a split word that starts with a non-ASCII letter", async () => {
    const md = await markdownOf(["Die deutsche \xDCber-", "setzung ist gut."]);
    expect(md).toContain("\xDCbersetzung");
  });

  it("keeps the hyphen, with no space, when the next line starts with a capital", async () => {
    const md = await markdownOf([
      "The Anglo-",
      "Saxon period began after the end of Roman rule in the island.",
    ]);
    expect(md).toContain("Anglo-Saxon");
  });
});

describe("lineEndHyphen", () => {
  const keepNoSpace = { hyphen: true, space: false };
  const keepSpace = { hyphen: true, space: true };
  const drop = { hyphen: false, space: false };
  const cases: Array<[string, string, typeof drop | null]> = [
    ["the conver-", "sion finished", drop],
    ["Die deutsche \xDCber-", "setzung", drop],
    ["care in low-", "and middle-income", keepSpace],
    ["pre-", "or post-test", keepSpace],
    ["a state-of-the-", "art system", keepNoSpace],
    ["English-to-", "German", keepNoSpace],
    ["greater-than-", "expected", keepNoSpace],
    ["antifungal-corti-", "costeroid", drop],
    ["low/mid/high-", "level", keepNoSpace],
    ["some user-", "Facing", keepNoSpace],
    ["the pre-", "2020 data", keepNoSpace],
    ["pages 10-", "12", null],
    ["see https://example.org/long-", "path/file", null],
    ["English-", "to-German texts", keepNoSpace],
    ["pre-", "or post-test", keepSpace],
    ["a dash -", "and", null],
    ["controls PM-", "sector", keepNoSpace],
    ["the Q-", "learning step", keepNoSpace],
    // The next piece has its own hyphen, so the break fell inside a compound ("proof-of-work").
    ["need to use a proof-", "of-work system", keepNoSpace],
    ["a two-", "by-four board", keepNoSpace],
  ];
  for (const [before, after, want] of cases) {
    it(`${before} | ${after}`, () => expect(lineEndHyphen(before, after)).toEqual(want));
  }
});

describe("lineEndHyphen stays linear", () => {
  it("does not slow down with a long run of non-space characters before the hyphen", () => {
    const ratio = bestRatio(() =>
      scalingRatio((n) => {
        lineEndHyphen(`${"x".repeat(n)} yy-`, "zz");
        lineEndHyphen(`${"x".repeat(n)}-`, "zz");
        lineEndHyphen(`${"x".repeat(n)}-`, "and");
      }, 20_000),
    );
    expect(ratio).toBeLessThan(8);
  });

  it("does not slow down when the next line is long", () => {
    const ratio = bestRatio(() =>
      scalingRatio((n) => {
        lineEndHyphen("word-", "a".repeat(n));
      }, 20_000),
    );
    expect(ratio).toBeLessThan(8);
  });

  it("builds the vocabulary in linear time for long punctuation runs", () => {
    const ratio = bestRatio(() =>
      scalingRatio((n) => {
        buildHyphenVocabulary([{ str: `${"-".repeat(n)}a ${"x".repeat(n)}` }]);
      }, 20_000),
    );
    expect(ratio).toBeLessThan(8);
  });
});
