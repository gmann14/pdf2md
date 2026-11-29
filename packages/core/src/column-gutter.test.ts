// @vitest-environment node
import { describe, expect, it } from "vitest";
import { convert } from "./converter.js";
import { detectColumnLayout } from "./detection.js";
import { makePdf, type TestPdfLine } from "./testing/make-pdf.js";
import { FULL, inOrder, twoColumns } from "./testing/layout-fixtures.js";

/** A detection item in the converter's top-down coordinates. */
function item(str: string, x: number, y: number, width: number, fontSize = 10) {
  return { str, x, y, width, height: fontSize, fontSize, fontName: "Helvetica", hasEOL: false, page: 1 };
}

/** A title and two full-width lines, then 30 rows of two columns 219pt wide. */
function titledPage(gutter: number) {
  const items = [
    item("Title", 54, 52, 440, 18),
    item("T01", 54, 80, 442.5),
    item("T02", 54, 92, 442.5),
  ];
  for (let i = 0; i < 30; i++) {
    items.push(item(`A${i}`, 54, 122 + 12 * i, 219));
    items.push(item(`B${i}`, 54 + 219 + gutter, 122 + 12 * i, 219));
  }
  return items;
}

describe("gutter width is judged against the body font size", () => {
  it.each([10, 12, 16, 24])("detects two columns under a title with a %ipt gutter", (gutter) => {
    const layout = detectColumnLayout(titledPage(gutter));
    expect(layout.type).toBe("two-column");
    expect(layout.gapCenter).toBeCloseTo(273 + gutter / 2, 0);
    expect(layout.splitY).toBe(122);
  });

  it("leaves an 8pt gutter alone (the stated limit of this fix)", () => {
    expect(detectColumnLayout(titledPage(8)).type).toBe("single");
  });

  it("reads a titled page with a 12pt gutter down each column", async () => {
    const lines: TestPdfLine[] = [
      { text: "A Study of Rivers and Bridges in the Northern Counties", x: 54, y: 740, size: 18 },
      { text: `T01 ${FULL}.`, x: 54, y: 712, size: 10 },
      { text: `T02 ${FULL}.`, x: 54, y: 700, size: 10 },
      ...twoColumns(12, 30, 670),
    ];
    const result = await convert(makePdf({ pages: [lines] }));
    expect(inOrder(result.markdown, "T01", "T02", "A01", "A30", "B01", "B30")).toBe(true);
  });
});
