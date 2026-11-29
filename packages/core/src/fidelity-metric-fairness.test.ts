// @vitest-environment node

import { describe, expect, it } from "vitest";
import { computeFidelity, countLostGlyphs, countSpaceBeforePunct, type TextLayer } from "../../../test-corpus/fidelity";

const layer = (text: string): TextLayer => ({
  pages: [{ text, bandNumbers: [], annotationUrls: [], links: [], internalLinkAnnotations: 0 }],
});

describe("space before punctuation", () => {
  it("is not counted inside a code fence or inline code", () => {
    const md = "Prose here .\n\n```\nx = foo ( a , b )\n```\n\nAnd `a , b` inline.";
    expect(countSpaceBeforePunct(md)).toBe(1);
  });

  it("is still counted in prose", () => {
    expect(countSpaceBeforePunct("a word , and more .")).toBe(2);
  });
});

describe("glyphs the text layer could not read", () => {
  it("counts control codes, private-use characters and U+FFFD", () => {
    expect(countLostGlyphs("ab\u0001cd�e")).toBe(3);
    expect(countLostGlyphs("plain text\n\twith tabs")).toBe(0);
  });

  // Lost glyphs do not excuse extra words. A credit per lost glyph cannot tell a digit the
  // converter read from the font from a number split in two or an invented token, so it let
  // hundreds of wrong tokens through on PDFs with many lost glyphs. Text the converter
  // recovers shows as extra words until the baseline records it with a reason.
  it("counts a number the text layer does not hold as an extra word, lost glyphs or not", () => {
    const m = computeFidelity(layer("Year \u0001\u0002\u0003\u0004 total"), "Year 2013 total");
    expect(m.extraWords).toBe(1);
  });

  it("counts a Greek letter the text layer does not hold as an extra word", () => {
    expect(computeFidelity(layer("Rate \uE001 value"), "Rate λ value").extraWords).toBe(1);
  });

  it("counts invented short words on a page with lost glyphs", () => {
    const m = computeFidelity(layer("Total \u0001\u0002\u0003\u0004\u0005\u0006 units"), "Total xj qz ab units");
    expect(m.extraWords).toBe(3);
    expect(m.fragmentRatePer10k).toBeGreaterThan(0);
  });

  it("does not count U+FFFD in the output as invalid when the text layer lost as many glyphs", () => {
    const m = computeFidelity(layer("Under \u0001\u0002 years"), "Under �� years");
    expect(m.validity["replacement-character"]).toBeUndefined();
  });

  it("still reports U+FFFD the text layer did not lose", () => {
    const m = computeFidelity(layer("Under 18 years"), "Under �� years");
    expect(m.validity["replacement-character"]).toBe(1);
  });
});
