import { describe, expect, it } from "vitest";
import { cleanText, foldMathAlphanumerics } from "./detection.js";
import { remapGlyphs } from "./glyph-maps.js";

describe("foldMathAlphanumerics (TX-3)", () => {
  it("folds math italic, bold and double-struck letters and digits", () => {
    expect(foldMathAlphanumerics("\u{1D465}\u{1D466}")).toBe("xy");
    expect(foldMathAlphanumerics("\u{1D400}\u{1D6FC}\u{1D7D9}")).toBe("Aα" + "1");
  });

  it("removes variation selectors after brackets and operators only", () => {
    expect(foldMathAlphanumerics("(︀ )︀ ∑︀")).toBe("( ) ∑");
    // After an emoji, the selector is not ours to touch.
    expect(foldMathAlphanumerics("❤️")).toBe("❤️");
    expect(foldMathAlphanumerics("a︀")).toBe("a︀");
  });

  it("reads a combining slash beside = as not equal", () => {
    expect(foldMathAlphanumerics("a ̸= b")).toBe("a ≠ b");
    expect(foldMathAlphanumerics("a ≠ b")).toBe("a ≠ b");
    expect(foldMathAlphanumerics("̸")).toBe("̸");
  });

  it("leaves other text alone", () => {
    for (const text of ["", "plain x = 1", "ℝ and ℓ(θ)", "ℒ ℎ"]) {
      expect(foldMathAlphanumerics(text)).toBe(text);
    }
  });

  it("runs inside cleanText", () => {
    expect(cleanText("\u{1D465} \u{1D466}")).toBe("x y");
  });
});

describe("remapGlyphs (TX-3)", () => {
  it("reads slot 15 of the TeX math italic font as epsilon", () => {
    expect(remapGlyphs("CMMI10", "\u000f-greedy")).toBe("ε-greedy");
    expect(remapGlyphs("CMMI12", "a\u000fb")).toBe("aεb");
  });

  it("leaves a character with no entry, a font that does not match and plain text alone", () => {
    expect(remapGlyphs("CMMI10", "\u0001x")).toBe("\u0001x");
    expect(remapGlyphs("Helvetica", "\u000f")).toBe("\u000f");
    expect(remapGlyphs("CMMI10", "")).toBe("");
    expect(remapGlyphs("CMMI10", "no control codes")).toBe("no control codes");
  });
});
