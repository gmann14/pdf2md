// @vitest-environment node
import { describe, expect, it } from "vitest";
import { getPdfjs } from "./pdf-compat.js";
import { segmentsFromOperatorList } from "./rulings.js";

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
