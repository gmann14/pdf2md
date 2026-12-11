// @vitest-environment node
import { describe, expect, it } from "vitest";
import { convert } from "./converter.js";
import { buildHyphenVocabulary, lineEndHyphen } from "./detection.js";
import { bestRatio, prebuilt, scalingRatio } from "./testing/scaling.js";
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

describe("lineEndHyphen keeps hyphens that no typesetter adds", () => {
  const keepNoSpace = { hyphen: true, space: false };
  const keepSpace = { hyphen: true, space: true };
  const drop = { hyphen: false, space: false };
  const vocab = buildHyphenVocabulary([{ str: "a paper on learning and a proof" }]);
  const cases: Array<[string, string, typeof drop | null]> = [
    // A word ending such as "ing" or "er" is the rest of a split word, not a link word.
    ["reinforcement learn-", "ing-based agents", drop],
    ["the encod-", "er-decoder model", drop],
    ["was greater-", "than-expected growth", keepNoSpace],
    // One letter before the hyphen is never a typesetter's break.
    ["report the p-", "value of each", keepNoSpace],
    ["trained an n-", "gram model", keepNoSpace],
    ["M-i-s-s-i-s-s-i-", "p-p-i.", keepNoSpace],
    // Capitals or a digit before the hyphen: a name or a label, not half a word.
    ["and the A3C-", "based agent", keepNoSpace],
    ["deaths were COVID-", "related in", keepNoSpace],
    ["on a non-GPU-", "based host", keepNoSpace],
    ["covers a 10-", "year period", keepNoSpace],
    ["from GPT-4-", "early exhibits", keepNoSpace],
    ["aged 5-", "to 10-year-olds", keepSpace],
    ["pages 10-", "12", null],
  ];
  for (const [before, after, want] of cases) {
    it(`${before} | ${after}`, () => expect(lineEndHyphen(before, after)).toEqual(want));
  }

  it("joins a split word the document spells whole, even when its second half is a link word", () => {
    expect(lineEndHyphen("printed on pa-", "per-based media", vocab)).toEqual(drop);
    expect(lineEndHyphen("needs a proof-", "of-work system", vocab)).toEqual(keepNoSpace);
  });

  it("writes them through the converter", async () => {
    const filler = "This line is plain filler text that makes the paragraph look like prose.";
    const md = await markdownOf([
      filler,
      "Deep reinforcement learn-",
      "ing-based agents report the p-",
      "value of each test over a 10-",
      "year period for the COVID-",
      "related cases.",
    ]);
    expect(md).toContain("learning-based agents report the p-value of each test over a 10-year period for the COVID-related cases.");
  });
});

describe("a line-end hyphen inside a link follows the link target", () => {
  it("keeps the hyphen of a web address that wraps over three lines", async () => {
    const url = "https://example.org/blog/administrative-data-nonresponse-bias-report.html";
    const pdf = makePdf({
      pages: [
        [
          { text: "The report is on the web for all readers and it is found at this place:", x: 72, y: 700, size: 11 },
          { text: "https://example.org/blog/", x: 72, y: 686, size: 11 },
          { text: "administrative-data-nonresponse-", x: 72, y: 672, size: 11 },
          { text: "bias-report.html", x: 72, y: 658, size: 11 },
        ],
      ],
      links: [
        { page: 1, rect: [70, 683, 300, 697], url },
        { page: 1, rect: [70, 669, 300, 683], url },
        { page: 1, rect: [70, 655, 300, 669], url },
      ],
    });
    const md = (await convert(pdf)).markdown;
    expect(md).toContain("administrative-data-nonresponse-bias-report.html](");
    expect(md).not.toContain("nonresponsebias");
  });

  it("still joins a split word in link text that the target does not hold", async () => {
    const pdf = makePdf({
      pages: [
        [
          { text: "The report is on the web for all readers and you can read the conver-", x: 72, y: 700, size: 11 },
          { text: "sion guide today.", x: 72, y: 686, size: 11 },
        ],
      ],
      links: [
        { page: 1, rect: [380, 697, 460, 711], url: "https://example.org/guide" },
        { page: 1, rect: [70, 683, 110, 697], url: "https://example.org/guide" },
      ],
    });
    const md = (await convert(pdf)).markdown;
    expect(md).toContain("conversion");
  });
});

describe("lineEndHyphen stays linear", () => {
  it("does not slow down with a long run of non-space characters before the hyphen", () => {
    const spaced = prebuilt((n) => `${"x".repeat(n)} yy-`);
    const run = prebuilt((n) => `${"x".repeat(n)}-`);
    const ratio = bestRatio(() =>
      scalingRatio((n) => {
        lineEndHyphen(spaced(n), "zz");
        lineEndHyphen(run(n), "zz");
        lineEndHyphen(run(n), "and");
      }, 20_000),
    );
    expect(ratio).toBeLessThan(8);
  });

  it("does not slow down when the next line is long", () => {
    const next = prebuilt((n) => "a".repeat(n));
    const ratio = bestRatio(() =>
      scalingRatio((n) => {
        lineEndHyphen("word-", next(n));
      }, 20_000),
    );
    expect(ratio).toBeLessThan(8);
  });

  it("builds the vocabulary in linear time for long punctuation runs", () => {
    // The items are built once, outside the timed work. Built inside it, the two long strings were
    // timed as well, and on the Linux CI runner that cost grew 16-fold for 4 times the length.
    const items = prebuilt((n) => [{ str: `${"-".repeat(n)}a ${"x".repeat(n)}` }]);
    const ratio = bestRatio(() => scalingRatio((n) => void buildHyphenVocabulary(items(n)), 20_000));
    expect(ratio).toBeLessThan(8);
  });
});
