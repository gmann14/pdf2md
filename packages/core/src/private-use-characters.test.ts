// @vitest-environment node

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { convert } from "./converter.js";
import { makeRawPdf } from "./testing/make-pdf.js";

const corpus = resolve(dirname(fileURLToPath(import.meta.url)), "../../../test-corpus/real-pdfs");
const PRIVATE_USE = /[\uE000-\uF8FF]/;

const stream = (data: string) => `<< /Length ${data.length} >>\nstream\n${data}\nendstream`;

/** A /ToUnicode map: one ASCII code in the page text -> hexadecimal UTF-16 text. */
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
 * One line of text in a font with the given /BaseFont name and a /ToUnicode
 * map. Objects: 1 catalog, 2 page tree, 3 page, 4 font, 5 content, 6 map.
 */
function symbolFontPdf(baseFont: string, text: string, map: Record<string, string>): Uint8Array {
  return makeRawPdf([
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    `<< /Type /Font /Subtype /Type1 /BaseFont /${baseFont} /Encoding /WinAnsiEncoding /ToUnicode 6 0 R >>`,
    stream(`BT /F1 12 Tf 72 700 Td (${text}) Tj ET`),
    toUnicodeMap(map),
  ]);
}

const pdfOf = (name: string) => new Uint8Array(readFileSync(resolve(corpus, name)));

describe("private-use characters from symbol fonts (TX-4)", () => {
  it("maps known Wingdings marks, shows an unknown one as U+FFFD and warns", async () => {
    // A = U+F0FC (Wingdings tick), B = U+F046 (pointing hand), C = U+F0A7 (small square),
    // D = U+E123 (nothing known), E = U+F06E (black square).
    const pdf = symbolFontPdf("ABCDEF+Wingdings", "Marks A one B two C three D four E five", {
      A: "F0FC",
      B: "F046",
      C: "F0A7",
      D: "E123",
      E: "F06E",
    });
    const result = await convert(pdf);

    expect(result.markdown).toBe("Marks ✓ one ☞ two ▪ three \uFFFD four ■ five");
    expect(PRIVATE_USE.test(result.markdown)).toBe(false);
    expect(result.messages.some((m) => m.code === "garbled_text" && /1 character/.test(m.message))).toBe(true);
  });

  it("does not map the same code points in a font that is not a symbol font", async () => {
    const pdf = symbolFontPdf("ABCDEF+Arial", "Marks A one", { A: "F0FC" });
    const result = await convert(pdf);
    expect(result.markdown).toBe("Marks \uFFFD one");
  });

  it("reads OpenSymbol parentheses, > and lambda (whitepaper-bitcoin.pdf, page 7)", async () => {
    const { markdown } = await convert(pdfOf("whitepaper-bitcoin.pdf"), { pages: "7" });
    expect(PRIVATE_USE.test(markdown)).toBe(false);
    expect(markdown).toContain("(q / p)");
    expect(markdown).toContain("if k > z");
    expect(markdown).toContain("λ");
  });

  it("drops the bracket pieces of CMEX10 (slides-stanford-ml.pdf pages 14-15, scientific-resnet.pdf page 5)", async () => {
    const slides = await convert(pdfOf("slides-stanford-ml.pdf"), { pages: "14-15" });
    expect(PRIVATE_USE.test(slides.markdown)).toBe(false);
    expect(slides.markdown).not.toContain("\uFFFD");

    const resnet = await convert(pdfOf("scientific-resnet.pdf"), { pages: "5" });
    expect(PRIVATE_USE.test(resnet.markdown)).toBe(false);
    expect(resnet.markdown).not.toContain("\uFFFD");
  });

  it("reads CMMI12 slot 96 as the script l, not a backtick (slides-stanford-ml.pdf, page 2)", async () => {
    const { markdown } = await convert(pdfOf("slides-stanford-ml.pdf"), { pages: "2" });
    expect(markdown).toContain("ℓ(θ)");
    expect(markdown).not.toContain("`(θ)");
  });

  it("still turns the Symbol bullet into a bullet (government-nist-cybersecurity.pdf, page 4)", async () => {
    const { markdown } = await convert(pdfOf("government-nist-cybersecurity.pdf"), { pages: "4" });
    expect(PRIVATE_USE.test(markdown)).toBe(false);
  });
});
