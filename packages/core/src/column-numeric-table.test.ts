// @vitest-environment node
import { describe, expect, it } from "vitest";
import { convert } from "./converter.js";
import { isProseColumnPage, type ColumnLayout, type DetectionItem } from "./detection.js";
import { makePdf, type TestPdfLine } from "./testing/make-pdf.js";

function item(str: string, x: number, y: number, width: number): DetectionItem {
  return { str, x, y, width, height: 10, fontSize: 10, fontName: "f", hasEOL: false, page: 1 };
}

const layout: ColumnLayout = { type: "two-column", gapCenter: 275 };

/** `count` full lines of text starting at x, 12pt apart (y grows down the page). */
function prose(x: number, count: number, top = 100): DetectionItem[] {
  return Array.from({ length: count }, (_, i) => item("words of running text", x, top + i * 12, 200));
}

/** `count` rows of three numbers across a 200pt column starting at x. */
function numberRows(x: number, count: number, top = 100): DetectionItem[] {
  return Array.from({ length: count }, (_, i) => [
    item(`${1000 + i * 7}`, x, top + i * 12, 30),
    item(`${(i * 1.3).toFixed(1)}`, x + 85, top + i * 12, 30),
    item(i % 4 === 0 ? "*–709" : `–${i}.2`, x + 170, top + i * 12, 30),
  ]).flat();
}

describe("a table of numbers is not two prose columns", () => {
  it("rejects row labels beside rows of numbers", () => {
    // Every label and every row of numbers runs the full width of its side, as lines of prose do.
    expect(isProseColumnPage([...prose(50, 20), ...numberRows(300, 20)], layout)).toBe(false);
  });

  it("still accepts prose beside a column that holds a small table of numbers", () => {
    const right = [...prose(300, 14), ...numberRows(300, 6, 100 + 14 * 12)];
    expect(isProseColumnPage([...prose(50, 20), ...right], layout)).toBe(true);
  });

  it("keeps each row of a wide table together in a long document", async () => {
    // A long label, then three number columns: a white gap runs down the middle of every row.
    // Each page has its own wording and its own height on the page, so nothing repeats as a running head.
    const xs = [54, 330, 420, 510];
    const areas = ["Northern", "Southern", "Eastern", "Western", "Central"];
    const tablePage = (area: string, p: number): TestPdfLine[] => {
      const top = 720 - p * 9;
      const lines: TestPdfLine[] = [{ text: `Households of the ${area} region by district`, x: 54, y: top + 22, size: 11 }];
      ["Household type", "Owned", "Rented", "Other"].forEach((text, c) => lines.push({ text, x: xs[c] as number, y: top, size: 10 }));
      for (let i = 0; i < 20; i++) {
        const row = [
          `${area} households with children, district ${String(i + 1).padStart(2, "0")}`,
          String(1000 + p * 100 + i * 7),
          String(2000 + p * 100 + i * 11),
          String(3000 + p * 100 + i * 13),
        ];
        row.forEach((text, c) => lines.push({ text, x: xs[c] as number, y: top - 14 - 14 * i, size: 10 }));
      }
      return lines;
    };
    const result = await convert(makePdf({ pages: areas.map(tablePage) }));
    expect(result.markdown).toMatch(/Northern households with children, district 01[^\n]*1000[^\n]*2000[^\n]*3000/);
    expect(result.markdown).toMatch(/Western households with children, district 10[^\n]*1363[^\n]*2399[^\n]*3417/);
    expect(result.markdown).toMatch(/Central households with children, district 20[^\n]*1533[^\n]*2609[^\n]*3647/);
  });
});
