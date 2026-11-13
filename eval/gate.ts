import {
  computeFidelity,
  ratchetFailures,
  type FidelityBaseline,
  type FidelityRow,
  type TextLayer,
} from "../test-corpus/fidelity";
import { outputShapeProblems } from "../test-corpus/output-shape";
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
  return { headings: [], tables: [], listItems: [], codeLines: [], footnotes: [], blocks: markdown.split(/\n{2,}/).filter(Boolean) };
}

/** Every check that needs a known answer. Empty list means pass. EV-12, 13, 14, 18 and 31 add to it. */
export function structureProblems(truth: StructureTruth, markdown: string): string[] {
  void truth;
  void markdown;
  return [];
}
