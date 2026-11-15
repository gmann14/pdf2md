// @vitest-environment node
import { describe, expect, it } from "vitest";
import { detectColumnLayout, isProseColumnPage, type ColumnLayout, type DetectionItem } from "./detection.js";
import { bestRatio, scalingRatio } from "./testing/scaling.js";

function item(str: string, x: number, y: number, width: number): DetectionItem {
  return { str, x, y, width, height: 10, fontSize: 10, fontName: "f", hasEOL: false, page: 1 };
}

const layout: ColumnLayout = { type: "two-column", gapCenter: 275 };

describe("column detection on a crafted page", () => {
  const twoColumns = (lines: number): DetectionItem[] =>
    Array.from({ length: lines }, (_, i) => [item("left", 50, 100 + i * 12, 200), item("right", 300, 100 + i * 12, 200)]).flat();

  it("finds the gutter of a page with thousands of lines in near-linear time", () => {
    // The consensus centre was found with a scan of every line's centre per line: 8,000 lines took
    // seconds. Linear work gives a ratio near 4, quadratic work near 16.
    const ratio = bestRatio(() => scalingRatio((n) => void detectColumnLayout(twoColumns(n)), 4000, 3));
    expect(ratio).toBeLessThan(8);
    expect(detectColumnLayout(twoColumns(40)).type).toBe("two-column");
  });

  it("does not overflow the stack on a line of 200,000 items", () => {
    const stacked = Array.from({ length: 200_000 }, () => item("x", 60, 100, 5));
    expect(() => isProseColumnPage([...twoColumns(20), ...stacked], layout)).not.toThrow();
  });
});
