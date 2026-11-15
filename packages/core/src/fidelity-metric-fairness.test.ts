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

  it("does not count recovered digits as extra words", () => {
    // The text layer holds a control code for each digit; the converter read them from the font.
    const source = "Year \u0001\u0002\u0003\u0004 total";
    const m = computeFidelity(layer(source), "Year 2013 total");
    expect(m.extraWords).toBe(0);
    expect(m.wordPrecision).toBe(1);
    expect(m.fragmentRatePer10k).toBe(0);
  });

  it("credits at most one extra word per unreadable glyph", () => {
    const source = "Year \u0001 total";
    const m = computeFidelity(layer(source), "Year 7 8 9 total");
    expect(m.extraWords).toBe(2);
  });

  it("charges a recovered number one unreadable glyph per digit", () => {
    // One lost glyph cannot have been a six-digit number: the number is invented.
    expect(computeFidelity(layer("Year \u0001 total"), "Year 123456 total").extraWords).toBe(1);
    // Six lost glyphs can.
    expect(computeFidelity(layer("Year \u0001\u0002\u0003\u0004\u0005\u0006 total"), "Year 123456 total").extraWords).toBe(0);
    // Four lost glyphs pay for one four-digit number, not for two.
    expect(computeFidelity(layer("Year \u0001\u0002\u0003\u0004 total"), "Year 2013 2014 total").extraWords).toBe(1);
  });

  it("excuses a Greek letter for a private-use character", () => {
    expect(computeFidelity(layer("Rate \uE001 value"), "Rate λ value").extraWords).toBe(0);
  });

  it("does not excuse a plain digit for a private-use character", () => {
    const m = computeFidelity(layer("Rate \uE001 value"), "Rate 7 value");
    expect(m.extraWords).toBe(1);
  });

  it("does not excuse long invented words", () => {
    const source = "Year \u0001\u0002\u0003 total";
    const m = computeFidelity(layer(source), "Year hallucinated total");
    expect(m.extraWords).toBe(1);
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

describe("a word hyphenated across a line break", () => {
  it("is fine whether the output joined it or left the halves where the text layer has them", () => {
    const source = "the very im-\nportant result";
    const joined = computeFidelity(layer(source), "the very important result");
    expect(joined.wordRecall).toBe(1);
    expect(joined.extraWords).toBe(0);
    // Two interleaved columns: the converter cannot join the halves, and says what it saw.
    const apart = computeFidelity(layer(source), "the very im- result portant");
    expect(apart.wordRecall).toBe(1);
    expect(apart.extraWords).toBe(0);
    expect(apart.fragmentRatePer10k).toBe(0);
  });

  it("still counts a word the output got wrong", () => {
    const m = computeFidelity(layer("the very im-\nportant result"), "the very impor tant result");
    expect(m.extraWords).toBe(2);
  });
});

describe("a hyphenated word the output lacks", () => {
  it("counts as one lost word, not two", () => {
    const m = computeFidelity(layer("the very im-\nportant result"), "the very result");
    expect(m.sourceWords).toBe(4);
    expect(m.wordRecall).toBe(0.75);
  });
});

describe("lost glyphs excuse only what a font can give back", () => {
  it("does not excuse invented two-letter words", () => {
    const source = "Total \u0001\u0002\u0003\u0004\u0005\u0006 units";
    const m = computeFidelity(layer(source), "Total xj qz ab units");
    expect(m.extraWords).toBe(3);
    expect(m.fragmentRatePer10k).toBeGreaterThan(0);
  });

  it("does not excuse a single ASCII letter", () => {
    const m = computeFidelity(layer("Total \u0001 units"), "Total x units");
    expect(m.extraWords).toBe(1);
  });

  it("still excuses a recovered number, one glyph per digit", () => {
    const m = computeFidelity(layer("Total \u0001\u0002 units"), "Total 42 units");
    expect(m.extraWords).toBe(0);
  });
});
