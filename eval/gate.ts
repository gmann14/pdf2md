import {
  computeFidelity,
  ratchetFailures,
  type FidelityBaseline,
  type FidelityRow,
  type TextLayer,
} from "../test-corpus/fidelity";
import { outputShapeProblems } from "../test-corpus/output-shape";
import { cellF1, parseTables, tableDetectionF1, teds, type Grid } from "./metrics/tables";
import { validityProblems } from "./metrics/validity";
import type { StructureTruth } from "./types";

export interface TextGateInput {
  file: string;
  layer: TextLayer;
  /** Whole-document Markdown. */
  markdown: string;
  /** Markdown per page, when the caller has it. Per-page checks are skipped without it. */
  pages?: readonly string[];
  baseline: FidelityBaseline[string];
}

/** Every check that needs only the PDF's own text layer. Empty list means pass. */
export function textProblems(input: TextGateInput): string[] {
  const { file, layer, markdown, pages, baseline } = input;
  const row: FidelityRow = { file, status: "success", ...computeFidelity(layer, markdown, pages) };
  const problems = ratchetFailures(row, baseline);
  // When a validity count rose, show where: rule, line and text for the first ten problems.
  if (problems.some((problem) => problem.startsWith("validity "))) {
    for (const found of validityProblems(markdown).slice(0, 10)) problems.push(`  ${found.rule} line ${found.line}: ${found.text}`);
  }
  problems.push(...outputShapeProblems(file, markdown));
  return problems;
}

/** Read the known answer from a Markdown document that is known to be right. */
export function truthFromMarkdown(markdown: string): StructureTruth {
  return { headings: [], tables: parseTables(markdown), listItems: [], codeLines: [], footnotes: [], blocks: markdown.split(/\n{2,}/).filter(Boolean) };
}

/** Every check that needs a known answer. Empty list means pass. EV-12, 13, 14, 18 and 31 add to it. */
export function structureProblems(truth: StructureTruth, markdown: string): string[] {
  const problems: string[] = [];
  const outTables = parseTables(markdown);
  const detection = tableDetectionF1(truth.tables, outTables);
  if (detection.recall < 1) problems.push(`tables: ${truth.tables.length} expected, recall ${detection.recall.toFixed(2)}`);
  if (detection.precision < 1) problems.push(`tables: precision ${detection.precision.toFixed(2)} (something that is not a table became one)`);
  truth.tables.forEach((reference, i) => {
    // Pair each expected table with the output table that matches it best.
    const best = outTables.reduce<Grid | undefined>((top, out) => (!top || teds(reference, out) > teds(reference, top) ? out : top), undefined);
    if (!best) return;
    if (teds(reference, best) < 0.95) problems.push(`table ${i + 1}: TEDS ${teds(reference, best).toFixed(4)} is below 0.95`);
    if (cellF1(reference, best) < 0.95) problems.push(`table ${i + 1}: cellF1 ${cellF1(reference, best).toFixed(4)} is below 0.95`);
  });
  return problems;
}
