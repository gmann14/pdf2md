// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
  computeFidelity,
  countBoldSpans,
  countCodeFences,
  countItalicSpans,
  countSpaceBeforePunct,
  dehyphenateLineBreaks,
  emphasisMarkerProblems,
  literalMarkerProblems,
  joinRawItems,
  multisetRecall,
  normalizeUrl,
  extractMarkdownLinks,
  numericTokens,
  ratchetFailures,
  renderedEmphasis,
  stripMarkdown,
  wordTokens,
  type FidelityRow,
  type TextLayer,
} from "../../../test-corpus/fidelity";
import { bestRatio, prebuilt, scalingRatio } from "./testing/scaling.js";

function layer(pages: Array<Partial<TextLayer["pages"][number]>>): TextLayer {
  return {
    pages: pages.map((p) => ({ text: "", bandNumbers: [], annotationUrls: [], links: [], internalLinkAnnotations: 0, ...p })),
  };
}

describe("fidelity tokenisation", () => {
  it("tokenises words case-insensitively and folds ligatures", () => {
    expect(wordTokens("The ﬁrst Word, 2022.")).toEqual(["the", "first", "word", "2022"]);
  });

  it("keeps grouped numbers as one numeric token", () => {
    expect(numericTokens("($46,752) and 3.5% in 2022.")).toEqual(["46,752", "3.5", "2022"]);
  });

  it("computes multiset recall", () => {
    expect(multisetRecall(["a", "a", "b"], ["a", "b"])).toBeCloseTo(2 / 3);
    expect(multisetRecall([], ["a"])).toBe(1);
  });

  it("joins touching raw items without a space and separated ones with a space", () => {
    const text = joinRawItems([
      { str: "services", x: 0, y: 10, width: 40, fontSize: 10, hasEOL: false },
      { str: ".", x: 40, y: 10, width: 2, fontSize: 10, hasEOL: false },
      { str: "Next", x: 46, y: 10, width: 20, fontSize: 10, hasEOL: true },
      { str: "line", x: 0, y: 22, width: 20, fontSize: 10, hasEOL: false },
    ]);
    expect(text).toBe("services. Next\nline");
  });
});

describe("fidelity markdown handling", () => {
  it("strips front matter, link targets and markup", () => {
    const md = "---\ntitle: X\n---\n\n# Head\n\n| a | b |\n| --- | --- |\n\nSee [the docs](https://example.com/a) **now**.";
    const text = stripMarkdown(md);
    expect(text).not.toContain("title");
    expect(text).not.toContain("example.com");
    expect(wordTokens(text)).toEqual(["head", "a", "b", "see", "the", "docs", "now"]);
  });

  it("counts emphasis spans, code fences and stray spaces before punctuation", () => {
    expect(countBoldSpans("a **bold span** and **x** but not ** loose **")).toBe(2);
    expect(countItalicSpans("an *italic* word, _also_ this, **not bold**")).toBe(2);
    expect(countCodeFences("```\ncode\n```\n\n```js\nmore\n```")).toBe(2);
    expect(countSpaceBeforePunct("services . Think ; ok, fine)")).toBe(2);
  });
});

describe("computeFidelity", () => {
  it("measures recall, link precision and stray spaces", () => {
    const source = layer([
      { text: "Revenue rose in 2022 to 46,752 dollars\n3", bandNumbers: ["3"], annotationUrls: ["https://a.example"], links: [{ url: "https://a.example", anchor: "2022" }] },
      { text: "See https://b.example for more" },
    ]);
    const md = "Revenue rose in [2022](https://a.example) to dollars .\n\nSee [https://b.example](https://b.example) for more [x](https://a.example)";
    const m = computeFidelity(source, md);

    // 46,752 is missing; the page number "3" is excluded from the numeric source.
    expect(m.sourceNumbers).toBe(2);
    expect(m.numericRecall).toBeCloseTo(0.5);
    // Second a.example link has no annotation left to pay for it.
    expect(m.outputLinks).toBe(3);
    expect(m.linkAnnotations).toBe(1);
    expect(m.bareUrls).toBe(1);
    expect(m.linkPrecision).toBeCloseTo(2 / 3);
    expect(m.linkRecall).toBe(1);
    expect(m.linkTargetAccuracy).toBe(1);
    expect(m.spaceBeforePunct).toBe(1);
    expect(m.wordRecall).toBeLessThan(1);
  });

  it("counts a word hyphenated across a line break as one word", () => {
    expect(dehyphenateLineBreaks("the con-\ngress met\nCon-\n\ngress\nNon-\nProfit")).toBe(
      "the congress met\nCongress\nNon-\nProfit",
    );
    const m = computeFidelity(layer([{ text: "the con-\ngress met" }]), "the congress met");
    expect(m.sourceWords).toBe(3);
    expect(m.wordRecall).toBe(1);
  });

  it("reports no link precision or recall when there are no links", () => {
    const m = computeFidelity(layer([{ text: "plain" }]), "plain");
    expect(m.linkPrecision).toBeUndefined();
    expect(m.linkRecall).toBeUndefined();
  });
});

describe("emphasisMarkerProblems", () => {
  it("accepts well-formed nested emphasis", () => {
    expect(emphasisMarkerProblems("A **Key *term* here** and *x*.\n\n```\nx ** 2 ****\n```")).toEqual([]);
  });

  it("flags closed-and-reopened spans, empty-looking markers and bold in headings", () => {
    const problems = emphasisMarkerProblems("***a*** **b**\n\n***x*****y**\n\nSee ** this\n\n## **Title**");
    expect(problems.map((p) => p.split(":")[0])).toEqual([
      "** **",
      "****",
      "** followed by whitespace",
      "** in heading",
    ]);
  });
});

describe("link helpers run in linear time", () => {
  it("normalizes URLs as before", () => {
    expect(normalizeUrl(" HTTPS://Example.com/Path/). ")).toBe("https://example.com/path");
    expect(extractMarkdownLinks("[a [1]](https://x.org/a_(b)) [c](d)")).toEqual([
      { text: "a [1]", url: "https://x.org/a_(b)" },
      { text: "c", url: "d" },
    ]);
  });

  // Both were unanchored or nested unbounded patterns: trailing-punctuation
  // `[...]+$` on a long run of dots, and the link pattern on many `[` with no
  // `]`, each took about 2.5 s at 40,000 characters. They must stay linear.
  it("handles long punctuation and bracket runs", () => {
    expect(normalizeUrl(`http://a${".".repeat(200_000)}x`)).toHaveLength(200_009);
    expect(extractMarkdownLinks("[".repeat(200_000))).toEqual([]);
    const url = prebuilt((n) => `http://a${".".repeat(n)}x`);
    const brackets = prebuilt((n) => "[".repeat(n));
    const ratio = bestRatio(() =>
      scalingRatio((n) => {
        normalizeUrl(url(n));
        extractMarkdownLinks(brackets(n));
      }, 400_000),
    );
    expect(ratio).toBeLessThan(8);
  });
});

describe("renderedEmphasis", () => {
  // The literal-marker ratchet relies on a real CommonMark parse: markers
  // that fail the flanking rules must show up as literal `*`, and markers in
  // code or front matter must not.
  it("counts rendered spans and literal stars with their neighbourhood", () => {
    const md = "---\ntitle: a*b\n---\n\n**Bold** and *it*, but z**’s are** and `x*y`.";
    const r = renderedEmphasis(md);
    expect(r.bold).toBe(1);
    expect(r.italic).toBe(1);
    expect(r.literalStars).toHaveLength(4);
    expect(r.literalStars[0]?.context).toContain("z**’s are**");
    expect(literalMarkerProblems(md)).toHaveLength(4);
  });

  it("reports nothing for valid nested emphasis", () => {
    expect(literalMarkerProblems("**Key *term* here** and *Rules (**ICC Rules***) end.")).toEqual([]);
  });
});

describe("fidelity ratchet", () => {
  const row = (over: Partial<FidelityRow>): FidelityRow => ({
    file: "x.pdf",
    status: "success",
    sourceWords: 100,
    wordRecall: 0.95,
    sourceNumbers: 10,
    numericRecall: 0.9,
    linkAnnotations: 0,
    bareUrls: 0,
    outputLinks: 0,
    linkPrecision: 1,
    outputWords: 100,
    spaceBeforePunct: 0,
    spaceBeforePunctPer10k: 0,
    boldSpans: 0,
    italicSpans: 0,
    codeFences: 0,
    linkRecall: undefined,
    linkTargetAccuracy: undefined,
    internalLinkAnnotations: 0,
    sourceLinks: 0,
    unsupportedLinks: 0,
    supportedLinkUrls: 0,
    validity: {},
    wordPrecision: 1,
    extraWords: 0,
    fragmentRatePer10k: 0,
    ...over,
  });
  const base = { wordRecall: 0.95, numericRecall: 0.9, linkPrecision: 1, spaceBeforePunctPer10k: 0 };

  it("accepts equal or better metrics", () => {
    expect(ratchetFailures(row({ wordRecall: 0.96 }), base)).toEqual([]);
  });

  it("rejects regressions beyond tolerance", () => {
    const failures = ratchetFailures(
      row({ sourceWords: 10_000, wordRecall: 0.94, numericRecall: 0.89, linkPrecision: 0.5, spaceBeforePunctPer10k: 3 }),
      base,
    );
    expect(failures).toHaveLength(4);
  });
});
