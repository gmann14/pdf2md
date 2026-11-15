import { describe, expect, it } from "vitest";
import { cleanText, glyphNameToText, markUnmappedGlyphs, replaceByGlyphNames } from "./detection.js";
import { describePages } from "./page-status.js";

describe("markUnmappedGlyphs (TX-2)", () => {
  it("leaves the empty string and plain text alone", () => {
    expect(markUnmappedGlyphs("")).toEqual({ text: "", lost: 0 });
    expect(markUnmappedGlyphs("Plain text, 1 + 2.")).toEqual({ text: "Plain text, 1 + 2.", lost: 0 });
  });

  it("replaces control codes with U+FFFD and counts them", () => {
    expect(markUnmappedGlyphs("\u0001\u0002")).toEqual({ text: "��", lost: 2 });
    expect(markUnmappedGlyphs("a\u000Fb\u007Fc\u009Fd")).toEqual({ text: "a�b�c�d", lost: 3 });
  });

  it("keeps tab, newline, carriage return and the characters cleanText maps", () => {
    const kept = "a\tb\nc\rd\u0085e\u0091f\u0092g\u0093h\u0094i\u0096j\u0097";
    expect(markUnmappedGlyphs(kept)).toEqual({ text: kept, lost: 0 });
    expect(cleanText(markUnmappedGlyphs("x\u0085y").text)).toBe("x…y");
  });

  it("removes exactly the characters cleanText used to delete", () => {
    for (let code = 0; code < 0xa0; code++) {
      const c = String.fromCharCode(code);
      const deleted = cleanText(`a${c}b`) === "ab";
      expect(markUnmappedGlyphs(c).lost === 1).toBe(deleted);
    }
  });
});

describe("glyphNameToText (TX-2)", () => {
  it("reads digits and punctuation, with or without a suffix", () => {
    expect(glyphNameToText("one")).toBe("1");
    expect(glyphNameToText("one.tab")).toBe("1");
    expect(glyphNameToText("period.tab")).toBe(".");
    expect(glyphNameToText("eight.tab.alt")).toBe("8");
  });

  it("reads single letters and uniXXXX names", () => {
    expect(glyphNameToText("A")).toBe("A");
    expect(glyphNameToText("uni0041")).toBe("A");
    expect(glyphNameToText("uni03B5")).toBe("ε");
  });

  it("returns undefined for names it cannot read", () => {
    expect(glyphNameToText("g1")).toBeUndefined();
    expect(glyphNameToText("H17075")).toBeUndefined();
    expect(glyphNameToText("f_i")).toBeUndefined();
    expect(glyphNameToText(".notdef")).toBeUndefined();
    expect(glyphNameToText("")).toBeUndefined();
    expect(glyphNameToText("constructor")).toBeUndefined();
  });

  it("does not make half of a surrogate pair from a uniXXXX name", () => {
    // uniD83D alone is not a character; written out it would be invalid UTF-16 in the Markdown.
    expect(glyphNameToText("uniD83D")).toBeUndefined();
    expect(glyphNameToText("uniDFFF")).toBeUndefined();
    expect(glyphNameToText("uniD7FF")).toBe("\uD7FF");
  });
});

describe("replaceByGlyphNames (TX-2)", () => {
  const differences: unknown[] = [];
  differences[7] = "eight.tab";
  differences[25] = "one.tab";
  differences[1] = "g1";
  differences[2] = 42;

  it("reads named control codes and leaves the rest", () => {
    expect(replaceByGlyphNames("Under \u0019\u0007 years", differences)).toBe("Under 18 years");
    expect(replaceByGlyphNames("\u0001\u0002\u0003", differences)).toBe("\u0001\u0002\u0003");
  });

  it("does not touch ordinary characters, even where a name exists for their code", () => {
    differences[65] = "B";
    expect(replaceByGlyphNames("ABC", differences)).toBe("ABC");
  });

  it("does nothing without a differences list", () => {
    expect(replaceByGlyphNames("\u0019", [])).toBe("\u0019");
    expect(replaceByGlyphNames("", differences)).toBe("");
  });
});

describe("describePages (TX-2)", () => {
  it("names one page or a collapsed range", () => {
    expect(describePages([11])).toBe("page 11");
    expect(describePages([11, 12, 13, 15])).toBe("pages 11-13, 15");
  });
});
