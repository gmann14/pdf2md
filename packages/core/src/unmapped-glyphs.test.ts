// @vitest-environment node

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { convert } from "./converter.js";
import { makePdf, makeRawPdf, reportPages } from "./testing/make-pdf.js";
import { type3Pdf } from "./testing/type3-pdf.js";

const corpus = resolve(dirname(fileURLToPath(import.meta.url)), "../../../test-corpus/real-pdfs");

describe("glyphs with no Unicode mapping (TX-2)", () => {
  it("shows each lost glyph as U+FFFD and warns, naming the page", async () => {
    // Codes 1 and 2 have the glyph names "g1" and "g2": nothing says what they are.
    const pdf = type3Pdf({ 1: "g1", 2: "g2" }, "Under \\001\\002 years");
    const result = await convert(pdf);

    expect(result.markdown).toContain("Under \uFFFD\uFFFD years");
    const warning = result.messages.find((m) => m.code === "garbled_text");
    expect(warning?.severity).toBe("warning");
    expect(warning?.message).toMatch(/2 characters/);
    expect(warning?.message).toMatch(/page 1\b/);
    expect(result.status).toBe("partial");
  });

  it("does not warn about a page with no lost glyphs", async () => {
    const result = await convert(makePdf({ pages: reportPages(1) }));
    expect(result.messages.some((m) => m.code === "garbled_text")).toBe(false);
    expect(result.markdown).not.toContain("\uFFFD");
  });

  it("reads digits from glyph names that carry a suffix (one.tab is the digit 1)", async () => {
    // PDF.js cannot read "one.tab" or "eight.tab" and returns the control
    // characters U+0019 and U+0007. The text after the first dot only picks a
    // variant of the glyph (here: tabular figures), so the name is "one".
    const pdf = type3Pdf({ 7: "eight.tab", 25: "one.tab" }, "Under \\031\\007 years");
    const result = await convert(pdf);

    expect(result.markdown).toContain("Under 18 years");
    expect(result.messages.some((m) => m.code === "garbled_text")).toBe(false);
  });

  it("keeps the digits on a real page (tables-census-poverty.pdf, page 11)", async () => {
    const bytes = new Uint8Array(readFileSync(resolve(corpus, "tables-census-poverty.pdf")));
    const result = await convert(bytes, { pages: "11" });

    expect(result.markdown).toContain("Under 18 years");
    expect(result.markdown).toContain("15.0");
  });

  it("reports glyphs that nothing can recover (scientific-resnet.pdf, page 2)", async () => {
    // Two glyphs of MinionPro come back as U+0001. The font has no glyph names
    // for them either, so no rule can say what they are.
    const bytes = new Uint8Array(readFileSync(resolve(corpus, "scientific-resnet.pdf")));
    const result = await convert(bytes, { pages: "2" });

    expect(result.markdown).toContain("\uFFFD");
    const warning = result.messages.find((m) => m.code === "garbled_text");
    expect(warning?.message).toMatch(/2 characters/);
    expect(warning?.message).toMatch(/page 2\b/);
    expect(warning?.message).toMatch(/MinionPro-Regular/);
  });
});

describe("glyphs at codes that PDF.js reads as white space (TX-2)", () => {
  // Codes 9 to 13 are tab, line feed, vertical tab, form feed and carriage return. PDF.js
  // treats a glyph there as a space, so the text layer never holds it and no U+FFFD can mark it.
  const pdf = type3Pdf({ 13: "three.tab", 24: "period.tab", 25: "one.tab" }, "\\031\\015\\030\\015\\031");

  it("warns, with the count, the page and what the glyphs are", async () => {
    const result = await convert(pdf);

    expect(result.markdown).not.toContain("13.31"); // the two 3s are lost
    const warning = result.messages.find((m) => m.code === "garbled_text");
    expect(warning?.severity).toBe("warning");
    expect(warning?.message).toMatch(/2 characters/);
    expect(warning?.message).toMatch(/page 1\b/);
    expect(warning?.message).toMatch(/white space/);
    expect(warning?.message).toMatch(/\(3\)/);
    expect(result.status).toBe("partial");
  });

  // Putting them back needs the text items matched to the page's drawing operations. Not built yet.
  it.fails("puts the lost digits back", async () => {
    expect((await convert(pdf)).markdown).toContain("13.31");
  });

  it("does not warn when a white-space code holds a space glyph", async () => {
    const result = await convert(type3Pdf({ 13: "space", 25: "one.tab" }, "\\031\\015\\031"));
    expect(result.messages.some((m) => m.code === "garbled_text")).toBe(false);
  });

  it("counts them on a real page (tables-census-poverty.pdf, page 18)", async () => {
    // Figure 9: "2.00 to 3.99" comes out as ".00 to .99". The digits 2, 3, 5, 6 and 8 sit at codes 9 to 13.
    const bytes = new Uint8Array(readFileSync(resolve(corpus, "tables-census-poverty.pdf")));
    const result = await convert(bytes, { pages: "18" });

    const warning = result.messages.find((m) => /white space/.test(m.message));
    expect(warning?.code).toBe("garbled_text");
    expect(warning?.message).toMatch(/106 characters/);
    expect(warning?.message).toMatch(/page 18\b/);
    expect(warning?.message).toMatch(/Gotham-Book/);
  });
});

describe("selected pages only (TX-2)", () => {
  // Page 1 is set in a Type 3 font whose code 1 has no meaning. Page 2 is plain Helvetica.
  const stream = (data: string) => `<< /Length ${data.length} >>\nstream\n${data}\nendstream`;
  const twoPages = makeRawPdf([
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R 7 0 R] /Count 2 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type3 /FontBBox [0 0 600 700] /FontMatrix [0.001 0 0 0.001 0 0] /CharProcs << /g1 6 0 R >> /Encoding << /Type /Encoding /Differences [1 /g1] >> /FirstChar 1 /LastChar 1 /Widths [600] >>",
    stream("BT /F1 12 Tf 72 700 Td (Lost \\001 here) Tj ET"),
    stream("600 0 0 0 500 700 d1\n0 0 500 700 re f"),
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F2 8 0 R >> >> /Contents 9 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    stream("BT /F2 12 Tf 72 700 Td (A clean second page.) Tj ET"),
  ]);

  it("warns about a lost glyph on a selected page", async () => {
    const result = await convert(twoPages, { pages: "1" });
    expect(result.messages.find((m) => m.code === "garbled_text")?.message).toMatch(/page 1\b/);
  });

  it("does not warn about a lost glyph on a page that is only read as context", async () => {
    const result = await convert(twoPages, { pages: "2" });
    expect(result.markdown).toBe("A clean second page.");
    expect(result.messages).toEqual([]);
    expect(result.status).toBe("success");
  });
});
