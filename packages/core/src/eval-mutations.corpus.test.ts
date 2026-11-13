// @vitest-environment node
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { convert } from "./converter.js";
import { computeFidelity, extractTextLayer, toBaseline, type FidelityBaseline, type FidelityRow, type TextLayer } from "../../../test-corpus/fidelity";
import { textProblems } from "../../../eval/gate";
import { TEXT_MUTATIONS } from "../../../eval/mutations";

const corpusDir = resolve(dirname(fileURLToPath(import.meta.url)), "../../../test-corpus/real-pdfs");

const FILES = [
  "tables-cdc-report.pdf",
  "government-nist-cybersecurity.pdf",
  "legal-us-copyright-circular.pdf",
  "academic-attention-paper.pdf",
  "financial-berkshire-letter.pdf",
  "code-book-think-python.pdf",
];

// Remove a name when the item in brackets builds the metric that catches it.
// EV-2, EV-3 and EV-4 removed six names. `re-add-running-headers` is caught by the marker checks;
// EV-16 (furniture leaks) still adds the dedicated metric for it and must keep it caught.
// EV-11 (page NID) removed `shuffle-blocks` and `interleave-two-columns`. Nothing is pending now.
const PENDING = new Set<string>([]);

interface LoadedPdf {
  file: string;
  layer: TextLayer;
  pages: string[];
  baseline: FidelityBaseline[string];
  furnitureLines: string[];
  cleanProblems: string[];
}

const documentOf = (pages: readonly string[]): string => pages.filter(Boolean).join("\n\n");

/**
 * Stand-in until EV-16: the first or last text line of a page, when the same
 * line (digits ignored) is first or last on at least half the pages.
 */
function repeatedEdgeLines(layer: TextLayer): string[] {
  const key = (line: string) => line.replace(/\d+/g, "#").replace(/\s+/g, " ").trim().toLowerCase();
  const seen = new Map<string, { count: number; sample: string }>();
  for (const page of layer.pages) {
    const lines = page.text.split("\n").map((line) => line.trim()).filter(Boolean);
    const edges = new Set([lines[0], lines[lines.length - 1]].filter((line): line is string => !!line && /\p{L}{3}/u.test(line)));
    for (const line of edges) {
      const entry = seen.get(key(line)) ?? { count: 0, sample: line };
      entry.count += 1;
      seen.set(key(line), entry);
    }
  }
  const needed = Math.max(3, Math.ceil(layer.pages.length * 0.5));
  return [...seen.values()].filter((entry) => entry.count >= needed).map((entry) => entry.sample);
}

const loaded: LoadedPdf[] = [];

function newProblems(pdf: LoadedPdf, pages: readonly string[]): string[] {
  const problems = textProblems({ file: pdf.file, layer: pdf.layer, markdown: documentOf(pages), pages, baseline: pdf.baseline });
  return problems.filter((problem) => !pdf.cleanProblems.includes(problem));
}

beforeAll(async () => {
  for (const file of FILES) {
    const bytes = new Uint8Array(readFileSync(resolve(corpusDir, file)));
    const layer = await extractTextLayer(bytes.slice());
    const result = await convert(bytes.slice().buffer, { perPage: true });
    const pages = (result.pages ?? []).map((page) => page.markdown);
    const markdown = documentOf(pages);
    const row: FidelityRow = { file, status: result.status, ...computeFidelity(layer, markdown, pages) };
    const baseline = toBaseline([row])[file];
    const cleanProblems = textProblems({ file, layer, markdown, pages, baseline });
    loaded.push({ file, layer, pages, baseline, furnitureLines: repeatedEdgeLines(layer), cleanProblems });
  }
}, 600_000);

describe("mutation suite: text gates on six tracked PDFs", () => {
  it("loads all six PDFs with per-page Markdown", () => {
    expect(loaded.map((pdf) => pdf.file)).toEqual(FILES);
    for (const pdf of loaded) expect(pdf.pages.length, pdf.file).toBeGreaterThan(0);
  });

  for (const [name, mutate] of Object.entries(TEXT_MUTATIONS)) {
    const run = PENDING.has(name) ? it.fails : it;
    run(`catches ${name}`, () => {
      let changed = 0;
      let caught = 0;
      const missed: string[] = [];
      for (const pdf of loaded) {
        const damaged = mutate(pdf.pages, { seed: 7, furnitureLines: pdf.furnitureLines });
        if (documentOf(damaged) === documentOf(pdf.pages)) continue;
        changed += 1;
        if (newProblems(pdf, damaged).length > 0) caught += 1;
        else missed.push(pdf.file);
      }
      expect(changed, "the mutation must change at least two PDFs").toBeGreaterThanOrEqual(2);
      expect(caught, `not caught on: ${missed.join(", ")}`).toBeGreaterThanOrEqual(Math.min(5, changed - 1));
    });
  }
});
