// @vitest-environment node
import { describe, expect, it } from "vitest";
import { getPdfjs } from "./pdf-compat.js";
import { buildGrids, segmentsFromOperatorList, squaresFromOperatorList, type Segment } from "./rulings.js";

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
