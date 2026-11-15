// @vitest-environment node

import { describe, expect, it } from "vitest";
import { extractTextLayer, scoreLinks, type SourceLink } from "../../../test-corpus/fidelity";
import { makePdf, type TestPdfLine } from "./testing/make-pdf.js";

const SOURCE: SourceLink[] = [
  { url: "https://a.example/", anchor: "Alpha report" },
  { url: "https://b.example/", anchor: "Beta data set" },
  { url: "https://c.example/", anchor: "Gamma" },
];

describe("link scoring", () => {
  it("scores recall, target accuracy and precision per annotation", () => {
    const s = scoreLinks(SOURCE, [
      { text: "Alpha report", url: "https://a.example/" },
      { text: "Beta data", url: "https://wrong.example/" },
    ], "");
    expect(s.linkRecall).toBeCloseTo(0.6667, 4);
    expect(s.linkTargetAccuracy).toBe(0.5);
    expect(s.linkPrecision).toBe(1);
  });

  it("gives recall 0 and an undefined precision when the output has no links", () => {
    const s = scoreLinks(SOURCE, [], "");
    expect(s.linkRecall).toBe(0);
    expect(s.linkPrecision).toBeUndefined();
    expect(s.linkTargetAccuracy).toBeUndefined();
  });

  it("gives undefined recall when the PDF has no links, and counts an invented link against precision", () => {
    const s = scoreLinks([], [{ text: "here", url: "https://invented.example/" }], "plain text with no address");
    expect(s.linkRecall).toBeUndefined();
    expect(s.linkPrecision).toBe(0);
  });

  it("accepts an auto-linked bare URL that is printed in the source text", () => {
    const s = scoreLinks([], [{ text: "https://x.example/doc", url: "https://x.example/doc" }], "See https://x.example/doc for details.");
    expect(s.linkPrecision).toBe(1);
  });

  it("matches the right annotation when the same anchor text links to two places", () => {
    const twice: SourceLink[] = [{ url: "https://one.example/", anchor: "here" }, { url: "https://two.example/", anchor: "here" }];
    const s = scoreLinks(twice, [{ text: "here", url: "https://two.example/" }, { text: "here", url: "https://one.example/" }], "");
    expect(s.linkRecall).toBe(1);
    expect(s.linkTargetAccuracy).toBe(1); // prefer the unused output link with the same URL before any other
  });
});

describe("fidelity table stays readable by the report parser", () => {
  it("parseFidelitySection reads word recall, numeric recall and link precision back from formatFidelityTable", async () => {
    const { formatFidelityTable } = await import("../../../test-corpus/fidelity");
    const { parseFidelitySection } = await import("../../../autoresearch/compare-results");
    const row = {
      file: "x.pdf", status: "success", sourceWords: 100, wordRecall: 0.9, sourceNumbers: 10, numericRecall: 0.8,
      linkAnnotations: 2, bareUrls: 0, outputLinks: 2, linkPrecision: 0.5, linkRecall: 1, linkTargetAccuracy: 1, internalLinkAnnotations: 0, sourceLinks: 2, unsupportedLinks: 0, supportedLinkUrls: 0, validity: {},
      outputWords: 100, spaceBeforePunct: 0, spaceBeforePunctPer10k: 0, boldSpans: 0, italicSpans: 0, codeFences: 0,
      wordPrecision: 0.95, extraWords: 5, fragmentRatePer10k: 0,
    };
    const parsed = parseFidelitySection(`## Text Fidelity\n\n${formatFidelityTable([row])}`);
    expect(parsed?.["x.pdf"]).toEqual({ wordRecall: 90, numericRecall: 80, linkPrecision: 50 });
    const noLinks = parseFidelitySection(`## Text Fidelity\n\n${formatFidelityTable([{ ...row, outputLinks: 0, linkPrecision: undefined }])}`);
    expect(noLinks?.["x.pdf"]?.linkPrecision).toBe(100);
  });
});

describe("link ratchet and merging", () => {
  it("fails when links that were found are all dropped, instead of scoring 100%", async () => {
    const { ratchetFailures } = await import("../../../test-corpus/fidelity");
    const row = {
      file: "x.pdf", status: "success", sourceWords: 100, wordRecall: 1, sourceNumbers: 0, numericRecall: 1, linkAnnotations: 3, bareUrls: 0,
      outputLinks: 0, linkPrecision: undefined, linkRecall: 0, linkTargetAccuracy: undefined, internalLinkAnnotations: 0, sourceLinks: 3, unsupportedLinks: 0, supportedLinkUrls: 0, validity: {},
      outputWords: 100, spaceBeforePunct: 0, spaceBeforePunctPer10k: 0, boldSpans: 0, italicSpans: 0, codeFences: 0,
      wordPrecision: 1, extraWords: 0, fragmentRatePer10k: 0,
    };
    const base = { wordRecall: 1, numericRecall: 1, spaceBeforePunctPer10k: 0, linkRecall: 0.97, linkTargetAccuracy: 1, linkPrecision: 1 };
    const failures = ratchetFailures(row, base).join("\n");
    expect(failures).toMatch(/link recall: baseline 97\.0%, now no links found|link recall 0\.0% < baseline 97\.0%/);
    expect(failures).toMatch(/link target accuracy: baseline 100\.0%, now no links found/);
    expect(failures).toMatch(/link precision: baseline 100\.0%, now no links output/);
  });

  it("merges a link that wraps over two lines into one source link", async () => {
    const { mergeWrappedLinks } = await import("../../../test-corpus/fidelity");
    const box = (anchor: string, minY: number) => ({ url: "https://w.example/", anchor, minX: 50, maxX: 300, minY, maxY: minY + 10 });
    expect(mergeWrappedLinks([box("see the long", 100), box("link text", 112), box("far below", 300)])).toEqual([
      { url: "https://w.example/", anchor: "see the long link text" },
      { url: "https://w.example/", anchor: "far below" },
    ]);
  });
});

describe("unsupported links", () => {
  it("counts output links that match no PDF link and no printed URL", () => {
    const s = scoreLinks(SOURCE, [
      { text: "Alpha report", url: "https://a.example/" },
      { text: "here", url: "https://invented.example/" },
    ], "");
    expect(s.unsupportedLinks).toBe(1);
  });

  it("is 0 when there are no output links", () => {
    expect(scoreLinks(SOURCE, [], "").unsupportedLinks).toBe(0);
  });

  it("counts the distinct addresses of supported links, so a merged link is not a lost link", () => {
    const twoLinks = scoreLinks([], [
      { text: "Arduino", url: "https://x.example/" },
      { text: "site", url: "https://x.example/" },
      { text: "other", url: "https://y.example/" },
    ], "See https://x.example/ and https://y.example/ for details.");
    const merged = scoreLinks([], [
      { text: "Arduino site", url: "https://x.example/" },
      { text: "other", url: "https://y.example/" },
    ], "See https://x.example/ and https://y.example/ for details.");
    expect(twoLinks.supportedLinkUrls).toBe(2);
    expect(merged.supportedLinkUrls).toBe(2);
    expect(scoreLinks([], [{ text: "other", url: "https://y.example/" }], "See https://x.example/ and https://y.example/.").supportedLinkUrls).toBe(1);
  });
});

describe("text under a link annotation", () => {
  // The link is over the first line. The lines are 36 points apart, the same as the crop offset, so a
  // rectangle and a text position that are not in the same space land on the wrong line.
  const lines: TestPdfLine[] = [
    { text: "Alpha report here", x: 100, y: 700, size: 11 },
    { text: "Unrelated words sit lower", x: 100, y: 664, size: 11 },
    { text: "Third line of text", x: 136, y: 628, size: 11 },
  ];
  const link = { page: 1, rect: [98, 697, 200, 711] as [number, number, number, number], url: "https://a.example/" };

  it.each([
    ["a plain page", {}],
    ["a page whose crop box does not start at 0 0", { cropBox: { 1: [36, 36, 576, 756] as [number, number, number, number] } }],
    ["a rotated page", { rotate: { 1: 90 as const } }],
  ])("is read from the right line on %s", async (_label, options) => {
    const layer = await extractTextLayer(makePdf({ pages: [lines], links: [link], ...options }));
    expect(layer.pages[0]?.links).toEqual([{ url: "https://a.example/", anchor: "Alpha report here" }]);
  });

  it("is read for a line of text that is turned on the page", async () => {
    const turned: TestPdfLine[] = [{ text: "Sideways label", x: 300, y: 300, size: 11, turn: 1 }, ...lines];
    const layer = await extractTextLayer(makePdf({ pages: [turned], links: [{ page: 1, rect: [288, 298, 303, 380], url: "https://s.example/" }] }));
    expect(layer.pages[0]?.links).toEqual([{ url: "https://s.example/", anchor: "Sideways label" }]);
  });
});

// Not fixed: each needs a change to the pairing or merging design of EV-4, which would move the link
// numbers of the tracked corpus. Each `it.fails` turns red when the limit is lifted; make it a plain `it` then.
describe("known limits of link scoring", () => {
  it.fails("a link missing from the output does not take the output link of a later link with the same text", () => {
    const source: SourceLink[] = [{ url: "https://one.example/", anchor: "read more" }, { url: "https://two.example/", anchor: "read more" }];
    // Only the second link is in the output, with the right address. Source links are paired in order,
    // so the first one takes it and it is scored as a wrong target.
    const s = scoreLinks(source, [{ text: "read more", url: "https://two.example/" }], "");
    expect(s.linkRecall).toBe(0.5);
    expect(s.linkTargetAccuracy).toBe(1);
  });

  it.fails("separate links to one address on following lines are not merged as if one link had wrapped", async () => {
    const { mergeWrappedLinks } = await import("../../../test-corpus/fidelity");
    const row = (n: number) => ({ url: "https://w.example/", anchor: `Download part ${n}`, minX: 72, maxX: 160, minY: 100 + n * 14, maxY: 110 + n * 14 });
    expect(mergeWrappedLinks([row(0), row(1), row(2), row(3), row(4)])).toHaveLength(5);
  });

  it.fails("two links to one address far apart on the same line are not merged", async () => {
    const { mergeWrappedLinks } = await import("../../../test-corpus/fidelity");
    const at = (anchor: string, minX: number) => ({ url: "https://w.example/", anchor, minX, maxX: minX + 30, minY: 100, maxY: 110 });
    expect(mergeWrappedLinks([at("here", 100), at("there", 400)])).toHaveLength(2);
  });
});
