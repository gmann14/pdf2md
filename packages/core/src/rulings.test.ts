// @vitest-environment node
import { describe, expect, it } from "vitest";
import { getPdfjs } from "./pdf-compat.js";
import { bestRatio, scalingRatio } from "./testing/scaling.js";
import {
  buildGrids,
  fillGrid,
  gridRows,
  itemsInGrid,
  segmentsFromOperatorList,
  squaresFromOperatorList,
  type GridText,
  type Segment,
} from "./rulings.js";

const path = (...nums: number[]) => [new Float32Array(nums)];
const line = (x1: number, y1: number, x2: number, y2: number) => path(0, x1, y1, 1, x2, y2);
const rect = (x: number, y: number, w: number, h: number) =>
  path(0, x, y, 1, x + w, y, 1, x + w, y + h, 1, x, y + h, 4);
type Op = [number, unknown[] | null];
const list = (ops: Op[]) => ({ fnArray: ops.map((o) => o[0]), argsArray: ops.map((o) => o[1]) });

describe("segmentsFromOperatorList (TB-8)", () => {
  it("reads a stroked line", async () => {
    const { OPS } = await getPdfjs();
    const { segments } = segmentsFromOperatorList(
      list([[OPS.constructPath, [OPS.stroke, line(72, 700, 472, 700), null]]]), OPS);
    expect(segments).toEqual([{ x1: 72, y1: 700, x2: 472, y2: 700 }]);
  });

  it("reads the four edges of a stroked rectangle", async () => {
    const { OPS } = await getPdfjs();
    const { segments } = segmentsFromOperatorList(
      list([[OPS.constructPath, [OPS.stroke, rect(100, 600, 200, 50), null]]]), OPS);
    expect(segments).toHaveLength(4);
    expect(segments.filter((s) => s.y1 === s.y2)).toHaveLength(2);
  });

  it("reads a thin filled rectangle as one line along its centre", async () => {
    const { OPS } = await getPdfjs();
    const { segments } = segmentsFromOperatorList(
      list([[OPS.constructPath, [OPS.fill, rect(72, 699.5, 400, 1), null]]]), OPS);
    expect(segments).toEqual([{ x1: 72, y1: 700, x2: 472, y2: 700 }]);
  });

  it("applies transform, and undoes it on restore", async () => {
    const { OPS } = await getPdfjs();
    const { segments } = segmentsFromOperatorList(list([
      [OPS.save, null],
      [OPS.transform, [1, 0, 0, 1, 100, 50]],
      [OPS.constructPath, [OPS.stroke, line(0, 0, 200, 0), null]],
      [OPS.restore, null],
      [OPS.constructPath, [OPS.stroke, line(0, 0, 200, 0), null]],
    ]), OPS);
    expect(segments).toEqual([{ x1: 100, y1: 50, x2: 300, y2: 50 }, { x1: 0, y1: 0, x2: 200, y2: 0 }]);
  });

  it("applies a scale", async () => {
    const { OPS } = await getPdfjs();
    const { segments } = segmentsFromOperatorList(list([
      [OPS.transform, [2, 0, 0, 2, 0, 0]],
      [OPS.constructPath, [OPS.stroke, line(10, 10, 10, 60), null]],
    ]), OPS);
    expect(segments).toEqual([{ x1: 20, y1: 20, x2: 20, y2: 120 }]);
  });

  it("ignores big filled boxes, curves, slanted lines, unpainted paths and specks", async () => {
    const { OPS } = await getPdfjs();
    const { segments } = segmentsFromOperatorList(list([
      [OPS.constructPath, [OPS.fill, rect(72, 600, 400, 100), null]],
      [OPS.constructPath, [OPS.stroke, path(0, 0, 0, 2, 10, 10, 20, 20, 30, 0), null]],
      [OPS.constructPath, [OPS.stroke, line(0, 0, 100, 100), null]],
      [OPS.constructPath, [OPS.endPath, line(0, 0, 100, 0), null]],
      [OPS.constructPath, [OPS.stroke, line(0, 0, 2, 0), null]],
    ]), OPS);
    expect(segments).toEqual([]);
  });

  it("puts a path drawn by an annotation where the annotation is, not where its own drawing starts", async () => {
    const { OPS } = await getPdfjs();
    // PDF.js draws an annotation from the page's own space, whatever matrix the
    // page content left behind, moved by the annotation's two matrices.
    const { segments } = segmentsFromOperatorList(list([
      [OPS.transform, [1, 0, 0, 1, 500, 500]],
      [OPS.beginAnnotation, ["a1", [72, 600, 472, 700], [1, 0, 0, 1, 72, 600], [1, 0, 0, 1, 0, 0], false]],
      [OPS.constructPath, [OPS.stroke, line(0, 50, 400, 50), null]],
      [OPS.endAnnotation, null],
      [OPS.constructPath, [OPS.stroke, line(0, 0, 100, 0), null]],
    ]), OPS);
    expect(segments).toEqual([{ x1: 72, y1: 650, x2: 472, y2: 650 }, { x1: 500, y1: 500, x2: 600, y2: 500 }]);
  });

  it("gives up on a page with too many paths", async () => {
    const { OPS } = await getPdfjs();
    const many = Array.from({ length: 11 }, (_, i): Op =>
      [OPS.constructPath, [OPS.stroke, line(0, i * 10, 100, i * 10), null]]);
    expect(segmentsFromOperatorList(list(many), OPS, { maxPathOps: 10 }))
      .toMatchObject({ skipped: true, segments: [], pathOps: 11 });
    expect(segmentsFromOperatorList(list(many), OPS).skipped).toBe(false);
  });
});

describe("squaresFromOperatorList (TB-24)", () => {
  it("reads one stroked 8 pt square", async () => {
    const { OPS } = await getPdfjs();
    const { squares } = squaresFromOperatorList(
      list([[OPS.constructPath, [OPS.stroke, rect(80, 636, 8, 8), null]]]), OPS);
    expect(squares).toEqual([{ x1: 80, y1: 636, x2: 88, y2: 644 }]);
  });

  it("reads a square painted with fill and stroke, and one closed by the paint operator", async () => {
    const { OPS } = await getPdfjs();
    const open = path(0, 10, 10, 1, 20, 10, 1, 20, 20, 1, 10, 20);
    const { squares } = squaresFromOperatorList(list([
      [OPS.constructPath, [OPS.fillStroke, rect(80, 636, 8, 8), null]],
      [OPS.constructPath, [OPS.closeStroke, open, null]],
      [OPS.constructPath, [OPS.stroke, open, null]],
    ]), OPS);
    expect(squares).toEqual([{ x1: 80, y1: 636, x2: 88, y2: 644 }, { x1: 10, y1: 10, x2: 20, y2: 20 }]);
  });

  it("ignores a big square, a filled-only square, a 6 x 12 box, a curved path and a slanted box", async () => {
    const { OPS } = await getPdfjs();
    const curved = path(0, 0, 0, 2, 2, 0, 8, 0, 8, 0, 1, 8, 8, 1, 0, 8, 4);
    const slanted = path(0, 0, 0, 1, 8, 2, 1, 8, 10, 1, 0, 8, 4);
    const { squares } = squaresFromOperatorList(list([
      [OPS.constructPath, [OPS.stroke, rect(72, 600, 40, 40), null]],
      [OPS.constructPath, [OPS.fill, rect(80, 636, 8, 8), null]],
      [OPS.constructPath, [OPS.stroke, rect(80, 600, 6, 12), null]],
      [OPS.constructPath, [OPS.stroke, rect(80, 560, 4, 4), null]],
      [OPS.constructPath, [OPS.stroke, curved, null]],
      [OPS.constructPath, [OPS.stroke, slanted, null]],
      [OPS.constructPath, [OPS.stroke, line(0, 0, 8, 0), null]],
    ]), OPS);
    expect(squares).toEqual([]);
  });

  it("maps a square inside save, transform and restore", async () => {
    const { OPS } = await getPdfjs();
    const { squares } = squaresFromOperatorList(list([
      [OPS.save, null],
      [OPS.transform, [1, 0, 0, 1, 100, 50]],
      [OPS.constructPath, [OPS.stroke, rect(0, 0, 8, 8), null]],
      [OPS.restore, null],
      [OPS.constructPath, [OPS.stroke, rect(0, 0, 8, 8), null]],
    ]), OPS);
    expect(squares).toEqual([{ x1: 100, y1: 50, x2: 108, y2: 58 }, { x1: 0, y1: 0, x2: 8, y2: 8 }]);
  });

  it("maps a scaled square, so a 4 pt box scaled by 2 is a checkbox", async () => {
    const { OPS } = await getPdfjs();
    const { squares } = squaresFromOperatorList(list([
      [OPS.transform, [2, 0, 0, 2, 0, 0]],
      [OPS.constructPath, [OPS.stroke, rect(10, 10, 4, 4), null]],
    ]), OPS);
    expect(squares).toEqual([{ x1: 20, y1: 20, x2: 28, y2: 28 }]);
  });

  it("gives nothing and no error for a page with too many paths", async () => {
    const { OPS } = await getPdfjs();
    const many = Array.from({ length: 6000 }, (_, i): Op =>
      [OPS.constructPath, [OPS.stroke, rect(10 + (i % 50) * 10, 10 + Math.floor(i / 50) * 10, 8, 8), null]]);
    expect(squaresFromOperatorList(list(many), OPS)).toMatchObject({ squares: [], skipped: true, pathOps: 6000 });
  });

  it("still reads ruling lines the same way after the walk was shared", async () => {
    const { OPS } = await getPdfjs();
    const ops = list([[OPS.constructPath, [OPS.stroke, rect(80, 636, 8, 8), null]]]);
    expect(segmentsFromOperatorList(ops, OPS).segments).toHaveLength(4);
  });
});

// These tests use y growing downwards, as the pipeline does after TB-10.
const h = (y: number, x1: number, x2: number): Segment => ({ x1, y1: y, x2, y2: y });
const v = (x: number, y1: number, y2: number): Segment => ({ x1: x, y1, x2: x, y2 });
const XS = [72, 172, 372, 472];
const YS = [100, 120, 150, 190];

describe("buildGrids (TB-9)", () => {
  it("makes nine closed cells from a fully ruled 3 x 3 table", () => {
    const [grid, ...rest] = buildGrids([...XS.map((x) => v(x, 100, 190)), ...YS.map((y) => h(y, 72, 472))]);
    expect(rest).toEqual([]);
    expect(grid.xs).toEqual(XS);
    expect(grid.ys).toEqual(YS);
    expect(grid.cells).toHaveLength(9);
    expect(grid.cells.every((c) => c.closed && c.rowSpan === 1 && c.colSpan === 1)).toBe(true);
  });

  it("snaps lines that are a point off and joins lines drawn in pieces", () => {
    const [grid] = buildGrids([
      v(72, 100, 190), v(172.8, 100, 145), v(172, 146, 190), v(372, 100, 190), v(472, 100, 190),
      h(100, 72, 472), h(120.6, 72, 250), h(120, 251, 472), h(150, 72, 472), h(190, 72, 472),
    ]);
    expect(grid.xs).toHaveLength(4);
    expect(grid.ys).toHaveLength(4);
    expect(grid.cells).toHaveLength(9);
  });

  it("merges cells where the line between them is missing", () => {
    // No vertical line between header cells 2 and 3; no horizontal line under row 2, column 1.
    const [grid] = buildGrids([
      v(72, 100, 190), v(172, 100, 190), v(372, 120, 190), v(472, 100, 190),
      h(100, 72, 472), h(120, 72, 472), h(150, 172, 472), h(190, 72, 472),
    ]);
    const at = (row: number, col: number) => grid.cells.find((c) => c.row === row && c.col === col);
    expect(grid.cells).toHaveLength(7);
    expect(at(0, 1)).toMatchObject({ colSpan: 2, rowSpan: 1, closed: true });
    expect(at(1, 0)).toMatchObject({ colSpan: 1, rowSpan: 2, closed: true });
  });

  it("treats separate cell boxes with narrow gutters as one grid", () => {
    const boxes: Segment[] = [];
    for (const [x1, x2] of [[72, 170], [172, 300]])
      for (const [y1, y2] of [[100, 118], [120, 138], [140, 158]])
        boxes.push(h(y1, x1, x2), h(y2, x1, x2), v(x1, y1, y2), v(x2, y1, y2));
    expect(buildGrids(boxes)).toHaveLength(1);
  });

  it("adds the missing outer sides when the horizontal rules run past the vertical ones", () => {
    const [grid] = buildGrids([
      h(100, 36, 472), h(120, 36, 472), h(150, 36, 472), h(190, 36, 472),
      v(172, 100, 190), v(372, 100, 190),
    ]);
    expect(grid.xs).toEqual([36, 172, 372, 472]);
    expect(grid.cells.filter((c) => c.closed)).toHaveLength(9);
  });

  it("does not call rules alone, or one box, a grid", () => {
    expect(buildGrids([h(100, 72, 472), h(120, 72, 472), h(150, 72, 472)])).toEqual([]);
    expect(buildGrids([h(100, 72, 472), h(150, 72, 472), v(72, 100, 150), v(472, 100, 150)])).toEqual([]);
  });
  it("returns nothing for no lines, and splits an L-shaped merge into open cells", () => {
    expect(buildGrids([])).toEqual([]);
    const grids = buildGrids([
      h(0, 0, 300), h(100, 0, 300), h(50, 100, 300),
      v(0, 0, 100), v(300, 0, 100), v(200, 0, 100), v(100, 0, 50),
    ]);
    expect(grids).toHaveLength(1);
    const open = grids[0].cells.filter((c) => !c.closed);
    expect(grids[0].cells).toHaveLength(5);
    expect(open.map((c) => [c.row, c.col, c.rowSpan, c.colSpan]).sort()).toEqual([[0, 0, 2, 1], [1, 1, 1, 1]]);
  });

  it("ignores lines that are neither horizontal nor vertical, or not finite", () => {
    expect(buildGrids([{ x1: 0, y1: 0, x2: 100, y2: 100 }, h(Number.NaN, 0, 10)])).toEqual([]);
  });
});


/** Text item: x is the left edge, y the baseline (y grows downwards), 10 pt high. */
const text = (str: string, x: number, y: number): GridText => ({ str, x, y, width: 5 * str.length, height: 10 });

describe("fillGrid (TB-10 step A)", () => {
  it("joins the wrapped lines of a cell with a space", () => {
    const [grid] = buildGrids([
      ...[72, 172, 372, 472].map((x) => v(x, 100, 190)), ...[100, 120, 150, 190].map((y) => h(y, 72, 472)),
    ]);
    const filled = fillGrid(grid, [
      text("Feature", 76, 114), text("Description", 176, 114), text("Status", 376, 114),
      text("Login", 76, 134), text("Users sign in with an email address", 176, 134),
      text("and a password.", 176, 146), text("Done", 376, 134),
      text("Search", 76, 164), text("Find any record by name.", 176, 164), text("Done", 376, 164),
    ]);
    expect(filled && gridRows(filled)).toEqual([
      ["Feature", "Description", "Status"],
      ["Login", "Users sign in with an email address and a password.", "Done"],
      ["Search", "Find any record by name.", "Done"],
    ]);
  });

  it("keeps a lowered mark on its line, and a small second line as a line of its own", () => {
    const [grid] = buildGrids([...XS.map((x) => v(x, 100, 190)), ...YS.map((y) => h(y, 72, 472))]);
    const filled = fillGrid(grid, [
      // A subscript: 6 pt, 3.3 pt under the baseline of "Gas", right after it.
      text("Gas", 76, 114), { str: "2", x: 91, y: 117.3, width: 3, height: 6 }, text("Unit", 176, 114), text("Note", 376, 114),
      // Not a mark: a line of small text a full line lower.
      text("Total", 76, 134), { str: "(restated)", x: 76, y: 142, width: 30, height: 6 }, text("kg", 176, 134), text("ok", 376, 134),
      text("Net", 76, 170), text("t", 176, 170), text("ok", 376, 170),
    ]);
    expect(filled && gridRows(filled)).toEqual([
      ["Gas2", "Unit", "Note"],
      ["Total (restated)", "kg", "ok"],
      ["Net", "t", "ok"],
    ]);
  });

  it("drops the gutters between separate cell boxes", () => {
    const boxes: Segment[] = [];
    for (const [x1, x2] of [[72, 170], [172, 300]])
      for (const [y1, y2] of [[100, 118], [120, 138], [140, 158]])
        boxes.push(h(y1, x1, x2), h(y2, x1, x2), v(x1, y1, y2), v(x2, y1, y2));
    const [grid] = buildGrids(boxes);
    const items = [0, 1, 2].flatMap((r) => [0, 1].map((c) => text(`r${r}c${c}`, c ? 180 : 78, 114 + r * 20)));
    const filled = fillGrid(grid, items);
    expect(filled && gridRows(filled)).toEqual([["r0c0", "r0c1"], ["r1c0", "r1c1"], ["r2c0", "r2c1"]]);
  });

  it("splits a ruled row that holds several rows of numbers", () => {
    const [grid] = buildGrids([
      h(100, 72, 372), h(120, 72, 372), h(160, 72, 372), v(72, 100, 160), v(172, 100, 160), v(372, 100, 160),
    ]);
    const filled = fillGrid(grid, [
      text("Range", 76, 114), text("Tax", 176, 114),
      text("0 - 9", 76, 134), text("10 - 19", 76, 146), text("20 - 29", 76, 158),
      text("480", 176, 134), text("850", 176, 146), text("1,020", 176, 158),
    ]);
    expect(filled && gridRows(filled)).toEqual([["Range", "Tax"], ["0 - 9", "480"], ["10 - 19", "850"], ["20 - 29", "1,020"]]);
  });

  it("refuses a grid that is mostly empty boxes (a form)", () => {
    const boxes: Segment[] = [];
    for (const [x1, x2] of [[72, 170], [172, 300]])
      for (const [y1, y2] of [[100, 118], [120, 138], [140, 158]])
        boxes.push(h(y1, x1, x2), h(y2, x1, x2), v(x1, y1, y2), v(x2, y1, y2));
    expect(fillGrid(buildGrids(boxes)[0], [text("Name", 78, 114)])).toBeNull();
  });
  const ruled = (xs: number[], ys: number[]): Segment[] => [
    ...xs.map((x) => v(x, ys[0], ys[ys.length - 1])), ...ys.map((y) => h(y, xs[0], xs[xs.length - 1])),
  ];

  it("joins touching items without a space and keeps items outside the grid out", () => {
    const [grid] = buildGrids(ruled([72, 172, 272], [100, 120, 140, 160]));
    const filled = fillGrid(grid, [
      text("Rate", 76, 114), text("Tax", 176, 114),
      text("12", 76, 134), { str: "%", x: 86, y: 134, width: 5, height: 10 }, text("3", 176, 134),
      text("a", 76, 154), text("b", 176, 154), text("outside", 300, 154),
    ]);
    expect(filled && gridRows(filled)).toEqual([["Rate", "Tax"], ["12%", "3"], ["a", "b"]]);
    expect(filled && itemsInGrid(filled, [text("outside", 300, 154), text("in", 76, 154)]).map((t) => t.str)).toEqual(["in"]);
  });

  it("refuses a grid with more than 20 columns", () => {
    const xs = Array.from({ length: 22 }, (_, i) => 20 + i * 20);
    const ys = [100, 120, 140];
    const [grid] = buildGrids(ruled(xs, ys));
    const items = [0, 1].flatMap((r) => xs.slice(0, -1).map((x, c) => text(`${c}`, x + 4, 114 + r * 20)));
    expect(fillGrid(grid, items)).toBeNull();
  });

  it("returns nothing for a grid with no text", () => {
    const [grid] = buildGrids(ruled([72, 172, 272], [100, 120, 140]));
    expect(fillGrid(grid, [])).toBeNull();
  });
  it("D2: refuses a grid whose ruled column holds text columns that are not ruled", () => {
    const [grid] = buildGrids(ruled([72, 172, 472], [100, 120, 140, 160, 180]));
    const rows = [0, 1, 2, 3].flatMap((r) => [
      text(`row${r}`, 76, 114 + r * 20), text("1.2", 180, 114 + r * 20), text("3.4", 400, 114 + r * 20),
    ]);
    expect(fillGrid(grid, rows)).toBeNull();
    // Two rows with such a gap are not enough to call it a hidden column.
    expect(fillGrid(grid, rows.filter((t) => !/^(1\.2|3\.4)$/.test(t.str) || t.y < 135))).not.toBeNull();
  });

  it("D4: refuses a boxed title (two rows, two columns)", () => {
    const [grid] = buildGrids(ruled([72, 172, 272], [100, 120, 140]));
    expect(fillGrid(grid, [text("Official", 76, 114), text("Poverty", 176, 114), text("Measure", 76, 134), text("Report", 176, 134)])).toBeNull();
  });

  it("D1: refuses a grid whose text sits mostly in spanning cells (a form)", () => {
    const ys = [100, 120, 140, 160, 180];
    // The middle line exists only in the first row: the other rows are one wide cell each.
    const [form] = buildGrids([v(72, 100, 180), v(272, 100, 180), v(172, 100, 120), ...ys.map((y) => h(y, 72, 272))]);
    const wide = [1, 2, 3].map((r) => text(`field ${r}`, 76, 114 + r * 20));
    expect(fillGrid(form, [text("a", 76, 114), text("b", 176, 114), ...wide])).toBeNull();
    const [plain] = buildGrids(ruled([72, 172, 272], ys));
    expect(fillGrid(plain, [text("a", 76, 114), text("b", 176, 114), ...wide, text("c", 176, 134), text("d", 176, 154), text("e", 176, 174)])).not.toBeNull();
  });
  it("keeps wrapped prose in one row, even when every cell wraps to the same number of lines", () => {
    const [grid] = buildGrids(ruled([72, 272, 472], [100, 120, 180, 200]));
    const filled = fillGrid(grid, [
      text("Topic", 76, 114), text("Notes", 276, 114),
      text("the first part of a long", 76, 134), text("it runs on past the end of", 276, 134),
      text("sentence that wraps", 76, 146), text("the line and goes on to", 276, 146),
      text("and then stops here", 76, 158), text("finish here in the end", 276, 158),
      text("Last", 76, 194), text("Row", 276, 194),
    ]);
    expect(filled && gridRows(filled)).toHaveLength(3);
  });

  it("refuses a grid when numbers stay stacked in a cell after the split step", () => {
    const [grid] = buildGrids(ruled([72, 172, 272], [100, 120, 180, 200]));
    const filled = fillGrid(grid, [
      text("Item", 76, 114), text("Cost", 176, 114),
      text("Heading only", 76, 134), text("10", 176, 146), text("20", 176, 158),
      text("Other", 76, 190), text("5", 176, 190),
    ]);
    expect(filled).toBeNull();
  });
  it("writes the items of a link as one Markdown link inside the cell", () => {
    const [grid] = buildGrids(ruled([72, 172, 372], [100, 120, 140, 160]));
    const url = "https://example.org/a?x=1";
    const first = text("https://example.org/a?", 176, 134);
    const second = { ...text("x=1", 176 + 110, 134) };
    const filled = fillGrid(
      grid,
      [text("Name", 76, 114), text("Link", 176, 114), text("Site", 76, 134), first, second, text("Other", 76, 154), text("none", 176, 154)],
      { href: (t) => (t === first || t === second ? url : undefined) },
    );
    expect(filled && gridRows(filled)[1]).toEqual(["Site", `[https://example.org/a?x=1](${url})`]);
  });
});

describe("buildGrids and fillGrid scale with the size of the table (TB-9, TB-10)", () => {
  const bigTable = (rows: number) => {
    const xs = [72, 172, 272, 372, 472, 572];
    const ys = Array.from({ length: rows + 1 }, (_, i) => 100 + i * 14);
    const lines = [...xs.map((x) => v(x, ys[0], ys[rows])), ...ys.map((y) => h(y, 72, 572))];
    const items = Array.from({ length: rows }, (_, r) =>
      xs.slice(0, -1).map((x, c) => text(`r${r}c${c}`, x + 4, ys[r] + 11))).flat();
    return { lines, items };
  };

  it("takes about four times as long for four times the rows, not sixteen", () => {
    const work = (rows: number) => {
      const { lines, items } = bigTable(rows);
      const [grid] = buildGrids(lines);
      const filled = fillGrid(grid, items);
      expect(filled && gridRows(filled)).toHaveLength(rows);
    };
    expect(bestRatio(() => scalingRatio(work, 300, 3))).toBeLessThan(6);
  });

  it("does not compare every gap with every other gap when one cell holds thousands of spaced marks", () => {
    // One line of tiny marks, each a column gap away from the next, in one cell
    // of a 3 x 3 grid: the hidden-column check (D2) used to take n x n steps.
    const work = (n: number) => {
      const w = n * 0.3 + 100;
      const [grid] = buildGrids([0, 1, 2, 3].flatMap((i) => [h(i * 30, 0, 3 * w), v(i * w, 0, 90)]));
      const items: GridText[] = [];
      for (let r = 0; r < 3; r++)
        for (let c = 0; c < 3; c++) if (r + c > 0) items.push({ str: "word", x: c * w + 10, y: r * 30 + 20, width: 20, height: 10 });
      for (let i = 0; i < n; i++) items.push({ str: "a", x: 10 + i * 0.3, y: 20, width: 0.05, height: 0.1 });
      // So many gaps in one ruled column: not a ruled table, left to the text detector.
      expect(fillGrid(grid, items)).toBeNull();
    };
    expect(bestRatio(() => scalingRatio(work, 1500, 3))).toBeLessThan(6);
  });
});

describe("fillGrid with a very long run of raised marks", () => {
  it("does not throw on 200,000 marks above one line", () => {
    const [grid] = buildGrids([...XS.map((x) => v(x, 100, 190)), ...YS.map((y) => h(y, 72, 472))]);
    const marks: GridText[] = [];
    for (let i = 0; i < 200_000; i++) marks.push({ str: "1", x: 80 + (i % 80), y: 109.5, width: 0.5, height: 6 });
    const items = [
      text("Feature", 76, 114), text("Description", 176, 114), text("Status", 376, 114),
      text("Login", 76, 134), text("Sign in", 176, 134), text("Done", 376, 134),
      text("Search", 76, 164), text("Find", 176, 164), text("Done", 376, 164),
      ...marks,
    ];
    expect(() => fillGrid(grid, items)).not.toThrow();
  });
});
