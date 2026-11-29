// @vitest-environment node

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { computeFidelity, countLostGlyphs, extractTextLayer, numericTokens } from "../../../test-corpus/fidelity";
import { glyphNameChar, readGlyphText, type LayerItem } from "../../../test-corpus/glyph-text";
import { makeRawPdf } from "./testing/make-pdf.js";
import { type3Pdf } from "./testing/type3-pdf.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const sourceText = async (pdf: Uint8Array) => (await extractTextLayer(pdf)).pages.map((p) => p.text).join("\n");

/** The Type 3 page of `type3Pdf`, with the page's drawing code given in full. */
function type3Page(differences: string, content: string): Uint8Array {
  const stream = (data: string) => `<< /Length ${data.length} >>\nstream\n${data}\nendstream`;
  const names = [...new Set(differences.match(/\/[\w.]+/g) ?? [])].map((name) => `${name} 6 0 R`).join(" ");
  return makeRawPdf([
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    `<< /Type /Font /Subtype /Type3 /FontBBox [0 0 600 700] /FontMatrix [0.001 0 0 0.001 0 0] /CharProcs << ${names} >> /Encoding << /Type /Encoding /Differences [${differences}] >> /FirstChar 0 /LastChar 31 /Widths [${Array(32).fill(600).join(" ")}] >>`,
    stream(content),
    stream("600 0 0 0 500 700 d1\n0 0 500 700 re f"),
  ]);
}

describe("the fidelity oracle reads control codes from glyph names", () => {
  // PDF.js returns U+0019 and U+0007 for "one.tab" and "eight.tab".
  const pdf = type3Pdf({ 7: "eight.tab", 25: "one.tab" }, "Under \\031\\007 years");

  it("a decoded digit run becomes source text", async () => {
    const text = await sourceText(pdf);
    expect(text).toBe("Under 18 years");
    expect(numericTokens(text)).toEqual(["18"]);
    expect(countLostGlyphs(text)).toBe(0);
  });

  it("an output with the digits is exact", async () => {
    const m = computeFidelity(await extractTextLayer(pdf), "Under 18 years");
    expect(m.wordRecall).toBe(1);
    expect(m.numericRecall).toBe(1);
    expect(m.extraWords).toBe(0);
  });

  it("an output that drops the digits loses recall", async () => {
    const m = computeFidelity(await extractTextLayer(pdf), "Under years");
    expect(m.sourceWords).toBe(3);
    expect(m.wordRecall).toBeCloseTo(2 / 3, 4);
    expect(m.numericRecall).toBe(0);
  });

  it("an output that invents digits still has extra words", async () => {
    const invented = computeFidelity(await extractTextLayer(pdf), "Under 18 years 46");
    expect(invented.extraWords).toBe(1);
    const wrong = computeFidelity(await extractTextLayer(pdf), "Under 81 years");
    expect(wrong.extraWords).toBe(1);
    expect(wrong.numericRecall).toBe(0);
  });

  it("leaves a code alone when its glyph name says nothing", async () => {
    const text = await sourceText(type3Pdf({ 1: "g1", 2: "g2" }, "Under \\001\\002 years"));
    expect(text).toBe("Under \u0001\u0002 years");
    expect(countLostGlyphs(text)).toBe(2);
  });

  it("does not read a bare number as a digit (a Type 3 font may name its glyphs 0, 1, 2 ...)", async () => {
    const text = await sourceText(type3Pdf({ 1: "1", 2: "2" }, "Under \\001\\002 years"));
    expect(text).toBe("Under \u0001\u0002 years");
  });
});

describe("the fidelity oracle reads digits at codes that PDF.js takes for white space", () => {
  // Codes 9 to 13 are tab, line feed, vertical tab, form feed and carriage return.
  // PDF.js writes a space for a glyph there, or nothing: the text layer never holds the digit.
  const glyphs = { 13: "three.tab", 24: "period.tab", 25: "one.tab" };
  const pdf = type3Pdf(glyphs, "\\031\\015\\030\\015\\031");

  it("a hidden digit inside a number becomes source text", async () => {
    const text = await sourceText(pdf);
    expect(text).toBe("13.31");
    expect(numericTokens(text)).toEqual(["13.31"]);
  });

  it("an output that drops the hidden digits loses recall, and its split number is extra", async () => {
    const layer = await extractTextLayer(pdf);
    expect(computeFidelity(layer, "13.31").numericRecall).toBe(1);
    expect(computeFidelity(layer, "13.31").extraWords).toBe(0);
    const dropped = computeFidelity(layer, "1 . 1");
    expect(dropped.numericRecall).toBe(0);
    expect(dropped.wordRecall).toBe(0);
    expect(dropped.extraWords).toBe(2);
  });

  it("an output that invents a digit still has an extra word", async () => {
    expect(computeFidelity(await extractTextLayer(pdf), "13.31 7").extraWords).toBe(1);
  });

  it("reads a hidden digit that starts or ends a string", async () => {
    expect(await sourceText(type3Pdf(glyphs, "\\015\\030\\031"))).toBe("3.1");
    expect(await sourceText(type3Pdf(glyphs, "\\031\\030\\015"))).toBe("1.3");
  });

  it("keeps a real space next to a hidden digit", async () => {
    const withSpace = { ...glyphs, 32: "space" };
    expect(await sourceText(type3Pdf(withSpace, "\\031\\015 \\015\\031"))).toBe("13 31");
  });

  it("reads a wide shift in a string as a word break (a table row drawn as one string)", async () => {
    const row = type3Page("13 /three.tab 24 /period.tab 25 /one.tab", "BT /F1 12 Tf 72 700 Td [(\\031\\030\\015) -2000 (\\015\\030\\031)] TJ ET");
    expect(numericTokens(await sourceText(row))).toEqual(["1.3", "3.1"]);
  });

  it("does not read a small shift between two glyphs (kerning) as a word break", async () => {
    const kerned = type3Page("13 /three.tab 24 /period.tab 25 /one.tab", "BT /F1 12 Tf 72 700 Td [(\\031) -60 (\\015\\030) 40 (\\015)] TJ ET");
    expect(numericTokens(await sourceText(kerned))).toEqual(["13.3"]);
  });

  it("does not take a space glyph at such a code for text", async () => {
    expect(await sourceText(type3Pdf({ 13: "space", 25: "one.tab" }, "\\031\\015\\031"))).toBe("1 1");
  });

  it("joins two strings that touch around a hidden digit", async () => {
    // "13" then "1" drawn right after it: one number, 131.
    const touching = type3Page("13 /three.tab 25 /one.tab", "BT /F1 12 Tf 72 700 Td (\\031\\015) Tj (\\031) Tj ET");
    expect(numericTokens(await sourceText(touching))).toEqual(["131"]);
    const leading = type3Page("13 /three.tab 25 /one.tab", "BT /F1 12 Tf 72 700 Td (\\031) Tj (\\015\\031) Tj ET");
    expect(numericTokens(await sourceText(leading))).toEqual(["131"]);
  });

  it("counts a hidden digit drawn on its own as source text", async () => {
    // Nothing of the second string reaches the text layer.
    const alone = type3Page("13 /three.tab 25 /one.tab", "BT /F1 12 Tf 72 700 Td (\\031\\031) Tj ET BT /F1 12 Tf 300 600 Td (\\015) Tj ET");
    const layer = await extractTextLayer(alone);
    expect(numericTokens(layer.pages[0]?.text ?? "").sort()).toEqual(["11", "3"]);
    expect(computeFidelity(layer, "11").numericRecall).toBe(0.5);
    expect(computeFidelity(layer, "11\n\n3").extraWords).toBe(0);
  });

  it("reads the numbers of a real page (tables-census-poverty.pdf, page 18)", async () => {
    // Figure 9. The digits 2, 3, 5, 6 and 8 sit at codes 9 to 13.
    const bytes = new Uint8Array(readFileSync(resolve(root, "test-corpus/real-pdfs/tables-census-poverty.pdf")));
    const page = (await extractTextLayer(bytes)).pages[17]?.text ?? "";
    expect(page).toContain("2.00 to 3.99");
    expect(page).toContain("Less than 0.50");
    expect(page).not.toContain(".00 to .99");
  });
});

describe("glyph names the oracle reads", () => {
  it("reads digits, letters, punctuation and Unicode names, with or without a suffix", () => {
    expect(glyphNameChar("one")).toBe("1");
    expect(glyphNameChar("one.tab")).toBe("1");
    expect(glyphNameChar("period.tab")).toBe(".");
    expect(glyphNameChar("A")).toBe("A");
    expect(glyphNameChar("z.sc")).toBe("z");
    expect(glyphNameChar("uni00E9")).toBe("\u00E9");
    expect(glyphNameChar("u1D400")).toBe("\u{1D400}");
  });

  it("reads nothing from a name that does not say what the glyph is", () => {
    for (const name of ["g1", "1", "space", "nbspace", ".notdef", "", "uni0020", "uni0009", "uniD800", "u110000", "constructor", "Alpha", undefined, 7]) {
      expect(glyphNameChar(name)).toBeUndefined();
    }
  });

  it("is the oracle's own code: it imports nothing, so it cannot run the converter's tables", () => {
    const source = readFileSync(resolve(root, "test-corpus/glyph-text.ts"), "utf-8");
    expect(source).not.toMatch(/^\s*import\s|\bimport\(|\brequire\(/m);
  });
});

describe("readGlyphText on drawing operations", () => {
  const codes = { setFont: 1, showText: 2, beginAnnotation: 3, endAnnotation: 4 };
  // Codes 1 to 9 are the digits 1 to 9 by name; code 13 is "five.tab", which PDF.js takes for a carriage return.
  const names: unknown[] = [undefined, "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];
  names[13] = "five.tab";
  const fontOf = () => ({ names, unit: 0.001 });
  const glyph = (char: string) => ({ unicode: char, originalCharCode: char.charCodeAt(0), width: 500 });
  const text = (...strings: string[]) => ({ fn: codes.showText, args: [strings.flatMap((s) => [...s].map(glyph))] });
  const setFont = { fn: codes.setFont, args: ["F1", 10] };
  const ops = (...list: Array<{ fn: number; args: unknown }>) => ({ fnArray: list.map((o) => o.fn), argsArray: list.map((o) => o.args) });
  const item = (str: string, x: number, width: number): LayerItem => ({ str, fontName: "F1", transform: [10, 0, 0, 10, x, 700], width, height: 10, hasEOL: false });
  const strings = (items: LayerItem[]) => items.map((i) => i.str);

  it("makes one item of two that one string drew around a hidden glyph", () => {
    // "Less than 0.50": PDF.js gives "Less than 0.", a blank item for the hole, and "0".
    const read = readGlyphText([item("Less than 0.", 0, 60), item(" ", 60, 1), item("0", 65, 5)], ops(setFont, text("Less than 0.\r0")), codes, fontOf);
    expect(strings(read)).toEqual(["Less than 0.50"]);
    expect(read[0]?.width).toBe(70);
  });

  it("gives a hidden glyph that ends a string to that string, not to the next one", () => {
    const read = readGlyphText([item("0.", 0, 10), item("Total", 100, 25)], ops(setFont, text("0.\r"), text("Total")), codes, fontOf);
    expect(strings(read)).toEqual(["0.5", "Total"]);
    expect(read[0]?.width).toBe(15);
  });

  it("reads control codes in the same pass", () => {
    const read = readGlyphText([item("\u0001.", 0, 10)], ops(setFont, text("\u0001.\r")), codes, fontOf);
    expect(strings(read)).toEqual(["1.5"]);
  });

  it("skips the text of annotations, which the text layer does not have", () => {
    const stamp = [{ fn: codes.beginAnnotation, args: [] }, text("\r\r"), { fn: codes.endAnnotation, args: [] }];
    const read = readGlyphText([item("0.", 0, 10)], ops(setFont, ...stamp, text("0.\r")), codes, fontOf);
    expect(strings(read)).toEqual(["0.5"]);
  });

  it("places nothing when the items are not the drawn glyphs in order, but still reads control codes", () => {
    const read = readGlyphText([item("\u0001b", 0, 10), item("a", 20, 5)], ops(setFont, text("\u0001a\r"), text("b")), codes, fontOf);
    expect(strings(read)).toEqual(["1b", "a"]);
  });

  it("places nothing when the page draws more than the text layer holds", () => {
    const read = readGlyphText([item("a", 0, 5)], ops(setFont, text("a\r"), text("b")), codes, fontOf);
    expect(strings(read)).toEqual(["a"]);
  });

  it("matches a ligature that the text layer spells out", () => {
    const read = readGlyphText([item("fi\u0001", 0, 15)], ops(setFont, text("\uFB01\r\u0001")), codes, fontOf);
    expect(strings(read)).toEqual(["fi51"]);
  });
});
