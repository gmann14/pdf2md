// @vitest-environment node
import { describe, expect, it } from "vitest";
import { columnFill, isProseColumnPage, type ColumnLayout, type DetectionItem } from "./detection.js";

function item(x: number, y: number, width: number): DetectionItem {
  return { str: "word", x, y, width, height: 10, fontSize: 10, fontName: "f", hasEOL: false, page: 1 };
}

/** `count` lines of the given width, starting at x, 12pt apart (y grows down the page). */
function column(x: number, count: number, width: number, top = 100): DetectionItem[] {
  return Array.from({ length: count }, (_, i) => item(x, top + i * 12, width));
}

const layout: ColumnLayout = { type: "two-column", gapCenter: 275 };

describe("columnFill", () => {
  it("is 0 for no lines and for a zero-width column", () => {
    expect(columnFill([])).toBe(0);
    expect(columnFill([[10, 10]])).toBe(0);
  });

  it("counts lines at least 85% as wide as the widest", () => {
    expect(columnFill([[0, 100], [0, 90], [0, 50], [0, 100]])).toBe(0.75);
  });
});

describe("isProseColumnPage", () => {
  it("accepts two columns of full lines", () => {
    const items = [...column(50, 20, 200), ...column(300, 20, 200)];
    expect(isProseColumnPage(items, layout)).toBe(true);
  });

  it("rejects short table-like lines in both columns", () => {
    // One long cell in ten, the rest short, as in a table or a code listing.
    const ragged = (x: number): DetectionItem[] =>
      Array.from({ length: 20 }, (_, i) => item(x, 100 + i * 12, i % 10 === 0 ? 200 : 40));
    expect(isProseColumnPage([...ragged(50), ...ragged(300)], layout)).toBe(false);
  });

  it("rejects a column with too few lines", () => {
    const items = [...column(50, 5, 200), ...column(300, 20, 200)];
    expect(isProseColumnPage(items, layout)).toBe(false);
  });

  it("rejects badly unbalanced columns", () => {
    const items = [...column(50, 12, 200), ...column(300, 40, 200)];
    expect(isProseColumnPage(items, layout)).toBe(false);
  });

  it("is not thrown off by a full-width line that runs across the gutter", () => {
    const items = [...column(50, 20, 200), ...column(300, 20, 200), item(50, 112, 450)];
    expect(isProseColumnPage(items, layout)).toBe(true);
  });

  it("accepts prose beside a column of short figure labels", () => {
    const items = [...column(50, 20, 200), ...column(300, 20, 30)];
    expect(isProseColumnPage(items, layout)).toBe(true);
  });

  it("rejects a code listing cut by a false gutter (full left ends, ragged right tails)", () => {
    const tails = Array.from({ length: 20 }, (_, i) => item(300 + (i % 7) * 11, 100 + i * 12, 20));
    expect(isProseColumnPage([...column(50, 20, 200), ...tails], layout)).toBe(false);
  });

  it("is false for a single-column layout or one without a gutter", () => {
    expect(isProseColumnPage(column(50, 20, 200), { type: "single" })).toBe(false);
    expect(isProseColumnPage(column(50, 20, 200), { type: "two-column" })).toBe(false);
    expect(isProseColumnPage([], layout)).toBe(false);
  });

  it("ignores items above the point where the columns begin", () => {
    const heading = Array.from({ length: 15 }, (_, i) => item(50, 10 + i, 450));
    const items = [...heading, ...column(50, 20, 200, 100), ...column(300, 20, 200, 100)];
    expect(isProseColumnPage(items, { ...layout, splitY: 98 })).toBe(true);
  });
});
