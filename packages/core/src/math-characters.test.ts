// @vitest-environment node

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { convert } from "./converter.js";
import { makeRawPdf } from "./testing/make-pdf.js";

const corpus = resolve(dirname(fileURLToPath(import.meta.url)), "../../../test-corpus/real-pdfs");

const stream = (data: string) => `<< /Length ${data.length} >>\nstream\n${data}\nendstream`;

/**
 * A /ToUnicode map says which Unicode text each character code stands for.
 * `map` goes from one ASCII character (the code in the page text) to the
 * hexadecimal UTF-16 text it stands for, for example { A: "D835DC53" }.
 */
function toUnicodeMap(map: Record<string, string>): string {
  const pairs = Object.entries(map).map(([code, utf16]) => `<${code.charCodeAt(0).toString(16).padStart(2, "0")}> <${utf16}>`);
  return stream(
    [
      "/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap",
      "/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def",
      "1 begincodespacerange\n<00> <FF>\nendcodespacerange",
      `${pairs.length} beginbfchar\n${pairs.join("\n")}\nendbfchar`,
      "endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend",
    ].join("\n"),
  );
}

/**
 * One line of text in a standard font that has a /ToUnicode map (optional) and
 * a chosen /BaseFont name.
 * Objects: 1 catalog, 2 page tree, 3 page, 4 font, 5 page content, 6 /ToUnicode map.
 */
function oneLinePdf(baseFont: string, text: string, map: Record<string, string> = {}): Uint8Array {
  const hasMap = Object.keys(map).length > 0;
  return makeRawPdf([
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    `<< /Type /Font /Subtype /Type1 /BaseFont /${baseFont} /Encoding /WinAnsiEncoding ${hasMap ? "/ToUnicode 6 0 R" : ""} >>`,
    stream(`BT /F1 12 Tf 72 700 Td (${text}) Tj ET`),
    toUnicodeMap(hasMap ? map : { A: "0041" }),
  ]);
}

describe("mathematical alphanumerics (TX-3, step 1)", () => {
  it("folds math-italic and bold letters to plain letters and removes stray marks", async () => {
    // Codes stand for: A = math italic f, B = math italic x, C = script L (a real letter-like symbol),
    // D = summation sign + variation selector 1, E = combining slash, F = math bold A,
    // G = math italic Greek alpha, H and I = brackets + variation selector 1.
    const pdf = oneLinePdf("Helvetica", "A B C D E= F G H I", {
      A: "D835DC53", // U+1D453
      B: "D835DC65", // U+1D465
      C: "2112",
      D: "2211FE00",
      E: "0338",
      F: "D835DC00", // U+1D400
      G: "D835DEFC", // U+1D6FC
      H: "0028FE00",
      I: "0029FE00",
    });
    const { markdown } = await convert(pdf);

    expect(markdown).not.toMatch(/[\u{1D400}-\u{1D7FF}]/u);
    expect(markdown).not.toMatch(/[\uFE00-\uFE0F]/);
    expect(markdown).toBe("f x ℒ ∑ ≠ A α ( )");
  });

  it("leaves a plain line of text alone", async () => {
    const { markdown } = await convert(oneLinePdf("Helvetica", "Plain text with x = 1 and (a, b)."));
    expect(markdown).toBe("Plain text with x = 1 and (a, b).");
  });
});

describe("Computer Modern letters with no map (TX-3, step 3)", () => {
  it("reads slot 15 of CMMI10 as epsilon (scientific-rl-survey.pdf, page 10)", async () => {
    const bytes = new Uint8Array(readFileSync(resolve(corpus, "scientific-rl-survey.pdf")));
    const { markdown } = await convert(bytes, { pages: "10" });
    expect(markdown).toContain("ε-greedy");
  });
});

describe("maths fonts with a known wrong map (TX-3, step 2)", () => {
  // MT2MIT is a MathTime font. In the textbook that the audit names it shows "=" as "D".
  const wrongLetters = "F.x; y/ D M.x; y/i C N.x; y/j";

  it("warns when a MathTime font shows none of = + ( )", async () => {
    const { messages, status } = await convert(oneLinePdf("ABCDEF+MT2MIT", wrongLetters));
    const warning = messages.find((m) => m.code === "garbled_text");
    expect(warning?.message).toMatch(/MT2MIT/);
    expect(warning?.message).toMatch(/page 1\b/);
    expect(status).toBe("partial");
  });

  it("does not warn when the same font does show = and ( )", async () => {
    const { messages } = await convert(oneLinePdf("ABCDEF+MT2MIT", "F(x, y) = M(x, y)i + N(x, y)j"));
    expect(messages.some((m) => m.code === "garbled_text")).toBe(false);
  });

  it("does not warn for an ordinary font with the same text", async () => {
    const { messages } = await convert(oneLinePdf("Helvetica", wrongLetters));
    expect(messages.some((m) => m.code === "garbled_text")).toBe(false);
  });
});
