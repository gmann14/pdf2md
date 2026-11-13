import MarkdownIt from "markdown-it";
import { normalizeText } from "./text";

/** One shared parser for every metric that reads Markdown structure. */
export const md = new MarkdownIt({ html: true });

/** A table as rows of cell text, header row first, each cell normalised. */
export type Grid = string[][];

/** Read GFM tables with the same kind of parser a reader's renderer uses. */
export function parseTables(markdown: string): Grid[] {
  const tokens = md.parse(markdown, {});
  const tables: Grid[] = [];
  let grid: Grid | null = null;
  let row: string[] | null = null;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type === "table_open") grid = [];
    else if (t.type === "tr_open") row = [];
    else if ((t.type === "th_open" || t.type === "td_open") && row) {
      const inline = tokens[i + 1]?.children ?? [];
      row.push(normalizeText(inline.filter((c) => c.type === "text" || c.type === "code_inline").map((c) => c.content).join("")));
    } else if (t.type === "tr_close" && grid && row) {
      grid.push(row);
      row = null;
    } else if (t.type === "table_close" && grid) {
      tables.push(grid);
      grid = null;
    }
  }
  return tables;
}

function levenshtein(a: string, b: string): number {
  const s = Array.from(a);
  const t = Array.from(b);
  let prev = Array.from({ length: t.length + 1 }, (_, j) => j);
  for (let i = 1; i <= s.length; i++) {
    const curr = [i];
    for (let j = 1; j <= t.length; j++) {
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + (s[i - 1] === t[j - 1] ? 0 : 1));
    }
    prev = curr;
  }
  return prev[t.length];
}

function cellCost(a: string, b: string, structureOnly: boolean): number {
  if (structureOnly || a === b) return 0;
  return levenshtein(a, b) / Math.max(Array.from(a).length, Array.from(b).length, 1);
}

/** Edit distance between two sequences with custom insert/delete and substitute costs. */
function sequenceDistance<T>(a: readonly T[], b: readonly T[], del: (x: T) => number, sub: (x: T, y: T) => number): number {
  let prev = [0];
  for (let j = 1; j <= b.length; j++) prev[j] = prev[j - 1] + del(b[j - 1]);
  for (let i = 1; i <= a.length; i++) {
    const curr = [prev[0] + del(a[i - 1])];
    for (let j = 1; j <= b.length; j++) {
      curr[j] = Math.min(prev[j] + del(a[i - 1]), curr[j - 1] + del(b[j - 1]), prev[j - 1] + sub(a[i - 1], b[j - 1]));
    }
    prev = curr;
  }
  return prev[b.length];
}

/**
 * Tree-edit-distance score for tables: 1 - distance / node count of the larger tree.
 * `structureOnly` ignores cell text (the benchmark's TEDS-S).
 */
export function teds(reference: Grid, output: Grid, options: { structureOnly?: boolean } = {}): number {
  const structureOnly = options.structureOnly ?? false;
  const nodes = (g: Grid): number => 1 + g.length + g.reduce((n, r) => n + r.length, 0);
  const rowDistance = (x: string[], y: string[]): number =>
    sequenceDistance(x, y, () => 1, (p, q) => cellCost(p, q, structureOnly));
  const distance = sequenceDistance(reference, output, (r) => 1 + r.length, rowDistance);
  return 1 - distance / Math.max(nodes(reference), nodes(output));
}

/** Every body cell as (row header, column header, value). */
export function cellTriples(grid: Grid): string[] {
  const out: string[] = [];
  for (let r = 1; r < grid.length; r++) {
    for (let c = 1; c < grid[r].length; c++) {
      out.push([grid[r][0], grid[0]?.[c] ?? "", grid[r][c]].join("\u0001").toLowerCase());
    }
  }
  return out;
}

export interface Prf {
  precision: number;
  recall: number;
  f1: number;
}

function prf(hit: number, referenceCount: number, outputCount: number): Prf {
  const precision = outputCount === 0 ? (referenceCount === 0 ? 1 : 0) : hit / outputCount;
  const recall = referenceCount === 0 ? 1 : hit / referenceCount;
  return { precision, recall, f1: precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall) };
}

export function multisetF1(reference: readonly string[], output: readonly string[]): Prf {
  const left = new Map<string, number>();
  for (const x of reference) left.set(x, (left.get(x) ?? 0) + 1);
  let hit = 0;
  for (const x of output) {
    const n = left.get(x) ?? 0;
    if (n > 0) {
      hit++;
      left.set(x, n - 1);
    }
  }
  return prf(hit, reference.length, output.length);
}

/** "Is each value still under the right header and beside the right row label?" */
export function cellF1(reference: Grid, output: Grid): number {
  return multisetF1(cellTriples(reference), cellTriples(output)).f1;
}

/** A reference table is found when an output table shares at least half of its distinct cell texts (Jaccard). */
export function tableDetectionF1(reference: readonly Grid[], output: readonly Grid[]): Prf {
  const bag = (g: Grid): Set<string> => new Set(g.flat().map((c) => c.toLowerCase()).filter(Boolean));
  const jaccard = (x: Set<string>, y: Set<string>): number => {
    let inter = 0;
    for (const v of x) if (y.has(v)) inter++;
    const union = x.size + y.size - inter;
    return union === 0 ? 0 : inter / union;
  };
  const used = new Set<number>();
  let hit = 0;
  for (const ref of reference) {
    const idx = output.findIndex((out, i) => !used.has(i) && jaccard(bag(ref), bag(out)) >= 0.5);
    if (idx >= 0) {
      used.add(idx);
      hit++;
    }
  }
  return prf(hit, reference.length, output.length);
}

/** Checks that need no known answer. Used by the validity gate on every tracked PDF. */
export function tableShapeProblems(tables: readonly Grid[]): string[] {
  const problems: string[] = [];
  tables.forEach((grid, i) => {
    const cells = grid.flat();
    if ((grid[0]?.length ?? 0) < 2) problems.push(`table ${i + 1}: only one column`);
    else if (cells.filter((cell) => cell.trim() === "").length > cells.length * 0.6) {
      problems.push(`table ${i + 1}: more than 60% of cells are empty`);
    }
  });
  return problems;
}
