// @vitest-environment node
import { describe, expect, it } from "vitest";
import { fixture } from "../../../eval/fixtures/generated";
import { cellF1, parseTables, tableDetectionF1, tableShapeProblems, teds } from "../../../eval/metrics/tables";
import { convert } from "./converter.js";

const T = "| Item | Qty | Price |\n| --- | --- | --- |\n| Apple | 3 | 1.20 |\n| Pear | 5 | 0.80 |\n";
const grid = () => parseTables(T)[0];

describe("parseTables", () => {
  it("reads a GFM table into a grid, header first", () => {
    expect(parseTables(T)).toEqual([[["Item", "Qty", "Price"], ["Apple", "3", "1.20"], ["Pear", "5", "0.80"]]]);
  });
  it("finds no table in prose that contains pipes", () => {
    expect(parseTables("Use a | b to pipe.\n\nItem Qty Price Apple 3 1.20\n")).toEqual([]);
  });
});

describe("teds", () => {
  it("is 1 for the same table", () => {
    expect(teds(grid(), grid())).toBe(1);
  });
  it("drops a little for one changed cell, and not at all in structure-only mode", () => {
    const changed = parseTables(T.replace("0.80", "0.90"))[0];
    expect(teds(grid(), changed)).toBeCloseTo(0.9808, 4);
    expect(teds(grid(), changed, { structureOnly: true })).toBe(1);
  });
  it("drops by the size of a lost row", () => {
    const short = parseTables(T.replace("| Pear | 5 | 0.80 |\n", ""))[0];
    expect(teds(grid(), short)).toBeCloseTo(0.6923, 4);
    expect(teds(grid(), short, { structureOnly: true })).toBeCloseTo(0.6923, 4);
  });
});

describe("cellF1", () => {
  it("catches two values swapped inside a row, which structure-only TEDS cannot", () => {
    const swapped = parseTables(T.replace("| Pear | 5 | 0.80 |", "| Pear | 0.80 | 5 |"))[0];
    expect(teds(grid(), swapped, { structureOnly: true })).toBe(1);
    expect(teds(grid(), swapped)).toBeCloseTo(0.8462, 4);
    expect(cellF1(grid(), swapped)).toBe(0.5);
  });
});

describe("tableDetectionF1", () => {
  it("counts a table that became prose as missed", () => {
    const other = parseTables("| A | B |\n| --- | --- |\n| x | y |\n")[0];
    const score = tableDetectionF1([grid(), other], [grid()]);
    expect(score.precision).toBe(1);
    expect(score.recall).toBe(0.5);
    expect(score.f1).toBeCloseTo(0.6667, 4);
    expect(tableDetectionF1([grid()], []).recall).toBe(0);
  });
});

describe("tableShapeProblems", () => {
  it("flags one-column and mostly-empty tables", () => {
    expect(tableShapeProblems(parseTables("| A |\n| --- |\n| x |\n"))).toEqual(["table 1: only one column"]);
    const sparse = "| A | B | C |\n| --- | --- | --- |\n|  |  |  |\n|  |  |  |\n| x |  |  |\n";
    expect(tableShapeProblems(parseTables(sparse))).toEqual(["table 1: more than 60% of cells are empty"]);
    expect(tableShapeProblems(parseTables(T))).toEqual([]);
  });
});

describe("table floors on generated fixtures", () => {
  it("borderless table: found once, TEDS at least 0.85", async () => {
    const f = fixture("borderless-table");
    const result = await convert(f.pdf.slice());
    const tables = parseTables(result.markdown);
    expect(tables).toHaveLength(1);
    expect(teds(f.truth.tables![0], tables[0])).toBeGreaterThanOrEqual(0.85);
    expect(cellF1(f.truth.tables![0], tables[0])).toBeGreaterThanOrEqual(0.85);
  });

  it("ruled table: found once, TEDS at least 0.95", async () => {
    const f = fixture("ruled-table");
    const result = await convert(f.pdf.slice());
    const tables = parseTables(result.markdown);
    expect(tables).toHaveLength(1);
    expect(teds(f.truth.tables![0], tables[0])).toBeGreaterThanOrEqual(0.95);
    expect(cellF1(f.truth.tables![0], tables[0])).toBeGreaterThanOrEqual(0.95);
  });
});
