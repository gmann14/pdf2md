// @vitest-environment node

import { readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { cleanText, markPrivateUse } from "./detection.js";
import { remapGlyphs } from "./glyph-maps.js";

const goldenDir = resolve(dirname(fileURLToPath(import.meta.url)), "../../../test-corpus/golden");

describe("markPrivateUse (TX-4)", () => {
  it("replaces each private-use character and counts it", () => {
    expect(markPrivateUse("abc")).toEqual({ text: "a�b�c�", lost: 3 });
  });

  it("leaves text with no private-use characters alone", () => {
    expect(markPrivateUse("")).toEqual({ text: "", lost: 0 });
    expect(markPrivateUse("Plain • text �")).toEqual({ text: "Plain • text �", lost: 0 });
  });

  it("works on the output of cleanText, which maps the known Symbol bullets first", () => {
    expect(markPrivateUse(cleanText(" item  item")).lost).toBe(0);
    expect(cleanText(" item")).toBe("• item");
  });
});

describe("bracket pieces (TX-4)", () => {
  it("cleanText drops U+F8E6 to U+F8FE and nothing next to them", () => {
    expect(cleanText("abc")).toBe("abc");
    expect(cleanText("abc")).toBe("abc");
  });
});

describe("remapGlyphs, symbol fonts (TX-4)", () => {
  it("maps known Wingdings and OpenSymbol code points", () => {
    expect(remapGlyphs("Wingdings", "  ")).toBe("✓ ☞ ■");
    expect(remapGlyphs("Wingdings-Regular", "")).toBe("✓");
    expect(remapGlyphs("OpenSymbol", "")).toBe("()>λ");
  });

  it("reads the backtick in a CMMI font as the script l, and only there", () => {
    expect(remapGlyphs("CMMI12", "`(θ)")).toBe("ℓ(θ)");
    expect(remapGlyphs("CMTT10", "`code`")).toBe("`code`");
    expect(remapGlyphs("Courier", "`code`")).toBe("`code`");
  });

  it("leaves a code point with no entry, and a font that does not match, alone", () => {
    expect(remapGlyphs("Wingdings", "")).toBe("");
    expect(remapGlyphs("Arial", "")).toBe("");
    expect(remapGlyphs("OpenSymbolX", "")).toBe("");
    expect(remapGlyphs("Wingdings", "plain")).toBe("plain");
  });
});

describe("the tracked corpus (TX-4)", () => {
  it("has no private-use character in any golden Markdown file", () => {
    const files = readdirSync(goldenDir).filter((f) => f.endsWith(".md"));
    expect(files.length).toBeGreaterThanOrEqual(28);
    const offenders = files.filter((f) => /[-]/.test(readFileSync(resolve(goldenDir, f), "utf8")));
    expect(offenders).toEqual([]);
  });
});
