// @vitest-environment node
import { describe, expect, it } from "vitest";
import { convert } from "./converter.js";
import { makePdf, type TestPdfLine } from "./testing/make-pdf.js";
import { columnLines, FULL, inOrder, twoColumns } from "./testing/layout-fixtures.js";

/** Pages 1 to 4 are two-column, pages 5 to 20 are single-column (an article and its appendix). */
function articleWithAppendix(): Uint8Array {
  const pages: TestPdfLine[][] = [];
  for (let p = 1; p <= 4; p++) pages.push(twoColumns(24, 30, 700, `P${p}`));
  for (let p = 5; p <= 20; p++) {
    pages.push(columnLines({ label: `S${p}L`, x: 72, top: 700, count: 30, filler: FULL }));
  }
  return makePdf({ pages });
}

describe("column decision does not depend on the page selection", () => {
  it("reads page 1 down each column in a whole-document run", async () => {
    const whole = await convert(articleWithAppendix(), { perPage: true });
    const page1 = whole.pages?.[0]?.markdown ?? "";
    expect(inOrder(page1, "P1A01", "P1A30", "P1B01", "P1B30")).toBe(true);
  });

  it("gives the same page 1 for the whole document and for pages: [1]", async () => {
    const pdf = articleWithAppendix();
    const whole = await convert(pdf, { perPage: true });
    const selected = await convert(articleWithAppendix(), { pages: [1], perPage: true });
    expect(selected.pages?.[0]?.markdown).toBe(whole.pages?.[0]?.markdown);
  });

  it("keeps a single-column page single in a long document", async () => {
    const whole = await convert(articleWithAppendix(), { perPage: true });
    const page5 = whole.pages?.[4]?.markdown ?? "";
    // The first and last three lines sit in the header and footer bands and,
    // repeating on 16 pages, are stripped as running text. Check the lines between.
    expect(inOrder(page5, "S5L04", "S5L05", "S5L27")).toBe(true);
  });
});
