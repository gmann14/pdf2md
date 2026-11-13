#!/usr/bin/env npx tsx
/**
 * Text-fidelity checks (no ground truth needed).
 *
 * Compares pdf2md's Markdown with the raw PDF.js text layer of the same PDF:
 *
 * - word recall: multiset overlap of word tokens (letters/digits, NFKC, lowercased);
 *   words hyphenated across a line break in the text layer count as one word
 * - numeric-token recall: tokens like `2022`, `46,752`, `3.5`; standalone
 *   numbers in the top/bottom page bands (page numbers) are excluded
 * - link precision: each output `](http…)` link must be paid for by a URL
 *   annotation or a bare URL in the text layer with the same URL (multiset match)
 * - space-before-punctuation rate: `[a-z] [.,;:)]` per 10,000 output words
 * - counts: bold spans, italic spans, code fences
 * - malformed emphasis (`****`, `** **`, `** ` opening a span); the ratchet requires none
 * - emphasis markers a CommonMark renderer (markdown-it) shows as a literal `*`,
 *   beyond the `*` the PDF prints itself; the ratchet requires none
 *
 * These are reported separately from the 9-dimension heuristic score so the
 * score history stays comparable.
 *
 * Usage:
 *   npx tsx --require ./test-corpus/node-polyfills.cjs test-corpus/fidelity.ts [dir ...]
 *     [--json out.json] [--save-md outDir] [--update-baseline]
 *
 * With no dirs, runs real-pdfs plus the three blind sets (missing dirs are skipped).
 * `--update-baseline` rewrites test-corpus/fidelity-baseline.json from real-pdfs.
 */

import { appendFile, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import MarkdownIt from "markdown-it";
import { convert } from "../packages/core/src/converter";
import { getPdfjs } from "../packages/core/src/pdf-compat";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface TextLayerPage {
  /** Raw page text: items joined the way a plain text dump would join them. */
  text: string;
  /** Numeric tokens that are standalone items in the top/bottom 8% (page numbers). */
  bandNumbers: string[];
  /** URLs of Link annotations on this page. */
  annotationUrls: string[];
}

export interface TextLayer {
  pages: TextLayerPage[];
}

export interface FidelityMetrics {
  /** Word tokens in the text layer. */
  sourceWords: number;
  /** Fraction (0–1) of text-layer word tokens found in the output (multiset). */
  wordRecall: number;
  /** Numeric tokens in the text layer, page numbers excluded. */
  sourceNumbers: number;
  /** Fraction (0–1) of text-layer numeric tokens found in the output (multiset). */
  numericRecall: number;
  /** URL link annotations in the PDF. */
  linkAnnotations: number;
  /** Bare http(s) URLs in the text layer. */
  bareUrls: number;
  /** `](http…)` links in the output. */
  outputLinks: number;
  /** Fraction (0–1) of output links matched by an annotation or bare URL. 1 when there are no links. */
  linkPrecision: number;
  /** Output words (whitespace-separated). */
  outputWords: number;
  /** Occurrences of `[a-z] [.,;:)]` in the output. */
  spaceBeforePunct: number;
  /** spaceBeforePunct per 10,000 output words. */
  spaceBeforePunctPer10k: number;
  boldSpans: number;
  italicSpans: number;
  codeFences: number;
  /** Fraction (0–1) of output word tokens that pair one-to-one with a text-layer token. 1 when the output is empty. */
  wordPrecision: number;
  /** Output word tokens that cannot be paired with a text-layer token. */
  extraWords: number;
  /** Unpaired output tokens of one or two characters, per 10,000 output tokens (split-word debris). */
  fragmentRatePer10k: number;
}

// ---------------------------------------------------------------------------
// Tokenisation helpers
// ---------------------------------------------------------------------------

const WORD_RE = /[\p{L}\p{N}]+/gu;
const NUMBER_RE = /\d(?:[\d,.]*\d)?/g;
const URL_RE = /https?:\/\/[^\s<>()[\]{}"']+/g;

function normalizeText(text: string): string {
  return text.normalize("NFKC").toLowerCase();
}

export function wordTokens(text: string): string[] {
  return normalizeText(text).match(WORD_RE) ?? [];
}

export function numericTokens(text: string): string[] {
  return (text.normalize("NFKC").match(NUMBER_RE) ?? []);
}

export function normalizeUrl(url: string): string {
  // Backward scans: an unanchored `[...]+$` regex is quadratic on a long run
  // of those characters followed by something else.
  const trimmed = url.trim();
  let end = trimmed.length;
  while (end > 0 && `.,;:!?'")]`.includes(trimmed[end - 1] ?? "")) end--;
  while (end > 0 && trimmed[end - 1] === "/") end--;
  return trimmed.slice(0, end).toLowerCase();
}

function counts(tokens: string[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const t of tokens) map.set(t, (map.get(t) ?? 0) + 1);
  return map;
}

/** Multiset recall of `source` tokens in `output` tokens. */
export function multisetRecall(source: string[], output: string[]): number {
  if (source.length === 0) return 1;
  const out = counts(output);
  let hit = 0;
  for (const [token, n] of counts(source)) {
    hit += Math.min(n, out.get(token) ?? 0);
  }
  return hit / source.length;
}

/** Tokens of `output` that cannot be paired one-to-one with a token of `source`. */
export function unpairedTokens(source: string[], output: string[]): string[] {
  const left = counts(source);
  const extra: string[] = [];
  for (const token of output) {
    const n = left.get(token) ?? 0;
    if (n > 0) left.set(token, n - 1);
    else extra.push(token);
  }
  return extra;
}

// ---------------------------------------------------------------------------
// Markdown handling
// ---------------------------------------------------------------------------

// One level of nested brackets in the text; the nested part excludes `[` so a
// line of many `[` and no `]` is not rescanned from every `[` (quadratic).
const MD_LINK_RE = /\[((?:[^\][]|\[[^\][]*\])*)\]\(([^()\s]*(?:\([^()\s]*\)[^()\s]*)*)\)/g;

export function extractMarkdownLinks(markdown: string): { text: string; url: string }[] {
  const links: { text: string; url: string }[] = [];
  for (const m of markdown.matchAll(MD_LINK_RE)) {
    links.push({ text: m[1], url: m[2] });
  }
  return links;
}

/** Strip Markdown syntax that is not document text: front matter, link targets, markers. */
export function stripMarkdown(markdown: string): string {
  let text = markdown.replace(/^---\n[\s\S]*?\n---\n?/, "").replace(/<!--[\s\S]*?-->/g, "");
  text = text.replace(MD_LINK_RE, (_m, label: string) => label);
  text = text
    .split("\n")
    .filter((line) => !/^\s*\|?\s*:?-{3,}/.test(line) && !/^```/.test(line))
    .map((line) => line.replace(/^#{1,6}\s+/, ""))
    .join("\n");
  return text.replace(/\*\*|__|`/g, "").replace(/\|/g, " ");
}

export function countBoldSpans(markdown: string): number {
  return (markdown.match(/\*\*(?=\S)[^*\n]*?\S\*\*/g) ?? []).length;
}

export function countItalicSpans(markdown: string): number {
  const withoutBold = markdown.replace(/\*\*/g, "");
  const star = withoutBold.match(/(?<![\w*])\*(?=\S)[^*\n]*?\S\*(?![\w*])|(?<![\w*])\*[^*\s]\*(?![\w*])/g) ?? [];
  const underscore = withoutBold.match(/(?<![\w_])_(?=\S)[^_\n]*?\S_(?![\w_])/g) ?? [];
  return star.length + underscore.length;
}

/**
 * Malformed emphasis outside code: `****`, `** **` (a span closed and
 * reopened), an opening `**` followed by whitespace, or `**` in a heading.
 * Returns one short description per hit.
 */
export function emphasisMarkerProblems(markdown: string): string[] {
  const problems: string[] = [];
  let inFence = false;
  for (const line of markdown.split("\n")) {
    if (/^```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const text = line.replace(/`[^`]*`/g, "");
    const checks: Array<[RegExp, string]> = [
      [/\*\*\*\*/, "****"],
      [/\*\* \*\*/, "** **"],
      [/(?:^|\s)\*\*\s/, "** followed by whitespace"],
    ];
    if (/^#{1,6} /.test(text)) checks.push([/\*\*/, "** in heading"]);
    for (const [re, label] of checks) {
      const m = text.match(re);
      if (m?.index !== undefined) {
        problems.push(`${label}: "${text.slice(Math.max(0, m.index - 20), m.index + 24)}"`);
      }
    }
  }
  return problems;
}

const commonmark = new MarkdownIt();

interface InlineToken {
  type: string;
  content: string;
  children: InlineToken[] | null;
}

/**
 * Render with markdown-it (CommonMark) and report what actually became
 * emphasis: the number of `<strong>` and `<em>` spans, and every `*` left as
 * literal text outside code. Each literal `*` comes with `key`, up to 2
 * non-space characters on each side in the rendered plain text, and a wider
 * `context`. YAML front matter is skipped.
 */
export function renderedEmphasis(markdown: string): {
  bold: number;
  italic: number;
  literalStars: Array<{ key: string; context: string }>;
} {
  const body = markdown.replace(/^---\n[\s\S]*?\n---\n/, "");
  let bold = 0;
  let italic = 0;
  const literalStars: Array<{ key: string; context: string }> = [];
  for (const block of commonmark.parse(body, {}) as unknown as InlineToken[]) {
    if (block.type !== "inline" || !block.children) continue;
    // Plain text of the inline content, and where its literal `*` are.
    let plain = "";
    const stars: number[] = [];
    for (const token of block.children) {
      if (token.type === "strong_open") bold++;
      else if (token.type === "em_open") italic++;
      if (token.type === "text") {
        for (let i = token.content.indexOf("*"); i >= 0; i = token.content.indexOf("*", i + 1)) {
          stars.push(plain.length + i);
        }
      }
      if (token.type === "text" || token.type === "code_inline") plain += token.content;
      else if (token.type === "softbreak" || token.type === "hardbreak") plain += " ";
    }
    for (const at of stars) {
      const left = plain.slice(0, at).replace(/\s+/g, "").slice(-2);
      const right = plain.slice(at + 1).replace(/\s+/g, "").slice(0, 2);
      literalStars.push({ key: `${left}*${right}`, context: plain.slice(Math.max(0, at - 20), at + 20) });
    }
  }
  return { bold, italic, literalStars };
}

/**
 * Every `*` that renders literally (CommonMark, outside code). For a PDF that
 * prints no `*` itself, each one is an emphasis marker that failed to render.
 */
export function literalMarkerProblems(markdown: string): string[] {
  return renderedEmphasis(markdown).literalStars.map(({ context }) => `literal emphasis marker: "${context}"`);
}

export function countCodeFences(markdown: string): number {
  const fences = markdown.split("\n").filter((line) => /^```/.test(line)).length;
  return Math.floor(fences / 2);
}

export function countSpaceBeforePunct(markdown: string): number {
  return (markdown.match(/[a-z] [.,;:)]/g) ?? []).length;
}

// ---------------------------------------------------------------------------
// Metrics
// ---------------------------------------------------------------------------

/**
 * Join words the PDF hyphenated across a line break ("con-\ngress" → "congress"),
 * as the converter's own hyphen repair does, so a correctly rejoined word in the
 * output is not counted as two missing fragments.
 */
export function dehyphenateLineBreaks(text: string): string {
  return text.replace(/(\p{Ll})-[ \t]*\n\s*(\p{Ll})/gu, "$1$2");
}

export function computeFidelity(layer: TextLayer, markdown: string): FidelityMetrics {
  const sourceText = layer.pages.map((p) => p.text).join("\n");
  const bodyText = stripMarkdown(markdown);

  const sourceWordTokens = wordTokens(dehyphenateLineBreaks(sourceText));
  const outputWordTokens = wordTokens(bodyText);

  // Numbers: remove one occurrence per page-band number (page numbers, running dates).
  const bandCounts = counts(layer.pages.flatMap((p) => p.bandNumbers));
  const sourceNumbers: string[] = [];
  for (const token of numericTokens(sourceText)) {
    const left = bandCounts.get(token) ?? 0;
    if (left > 0) {
      bandCounts.set(token, left - 1);
      continue;
    }
    sourceNumbers.push(token);
  }
  const outputNumbers = numericTokens(bodyText);

  // Links: every annotation URL or bare text-layer URL pays for one output link.
  const budget = new Map<string, number>();
  let linkAnnotations = 0;
  let bareUrls = 0;
  for (const page of layer.pages) {
    for (const url of page.annotationUrls) {
      linkAnnotations++;
      const key = normalizeUrl(url);
      budget.set(key, (budget.get(key) ?? 0) + 1);
    }
    for (const url of page.text.match(URL_RE) ?? []) {
      bareUrls++;
      const key = normalizeUrl(url);
      budget.set(key, (budget.get(key) ?? 0) + 1);
    }
  }
  const outputLinkUrls = extractMarkdownLinks(markdown.replace(/^---\n[\s\S]*?\n---\n?/, ""))
    .map((l) => l.url)
    .filter((url) => /^https?:\/\//i.test(url));
  let matched = 0;
  for (const [url, n] of counts(outputLinkUrls.map(normalizeUrl))) {
    matched += Math.min(n, budget.get(url) ?? 0);
  }

  const extra = unpairedTokens(sourceWordTokens, outputWordTokens);
  const wordPrecision = outputWordTokens.length === 0 ? 1 : 1 - extra.length / outputWordTokens.length;
  const fragments = extra.filter((t) => Array.from(t).length <= 2).length;
  const fragmentRatePer10k = outputWordTokens.length === 0 ? 0 : (fragments / outputWordTokens.length) * 10_000;

  const outputWords = bodyText.split(/\s+/).filter(Boolean).length;
  const spaceBeforePunct = countSpaceBeforePunct(markdown);

  return {
    sourceWords: sourceWordTokens.length,
    wordRecall: multisetRecall(sourceWordTokens, outputWordTokens),
    sourceNumbers: sourceNumbers.length,
    numericRecall: multisetRecall(sourceNumbers, outputNumbers),
    linkAnnotations,
    bareUrls,
    outputLinks: outputLinkUrls.length,
    linkPrecision: outputLinkUrls.length === 0 ? 1 : matched / outputLinkUrls.length,
    outputWords,
    spaceBeforePunct,
    spaceBeforePunctPer10k: outputWords === 0 ? 0 : (spaceBeforePunct / outputWords) * 10_000,
    boldSpans: countBoldSpans(markdown),
    italicSpans: countItalicSpans(markdown),
    codeFences: countCodeFences(markdown),
    wordPrecision,
    extraWords: extra.length,
    fragmentRatePer10k,
  };
}

// ---------------------------------------------------------------------------
// Raw PDF.js text layer
// ---------------------------------------------------------------------------

interface RawItem {
  str: string;
  x: number;
  y: number;
  width: number;
  fontSize: number;
  hasEOL: boolean;
}

/**
 * Join raw PDF.js items the way a plain text dump does: items on the same line
 * with no visible gap are concatenated, otherwise separated by a space; a line
 * change or `hasEOL` gives a newline. No other heuristics.
 */
export function joinRawItems(items: RawItem[]): string {
  let out = "";
  let prev: RawItem | null = null;
  for (const item of items) {
    if (prev) {
      const sameLine = Math.abs(item.y - prev.y) < Math.max(prev.fontSize, 1) * 0.5;
      if (prev.hasEOL || !sameLine) {
        out += "\n";
      } else {
        const gap = item.x - (prev.x + prev.width);
        const touching = gap < Math.max(prev.fontSize, 1) * 0.1;
        if (!touching && !/\s$/.test(out) && !/^\s/.test(item.str)) out += " ";
      }
    }
    out += item.str;
    prev = item;
  }
  return out;
}

export async function extractTextLayer(data: Uint8Array): Promise<TextLayer> {
  const { getDocument } = await getPdfjs();
  // Always hand PDF.js its own copy: it may detach the buffer it is given.
  const doc = await getDocument({ data: new Uint8Array(data), useSystemFonts: true }).promise;
  const pages: TextLayerPage[] = [];
  try {
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const [content, annotations] = await Promise.all([
        page.getTextContent(),
        page.getAnnotations(),
      ]);
      const viewport = page.getViewport({ scale: 1 });
      const items: RawItem[] = [];
      for (const raw of content.items) {
        if (!("str" in raw)) continue;
        if (raw.str.length === 0 && !raw.hasEOL) continue;
        items.push({
          str: raw.str,
          x: raw.transform[4],
          y: viewport.height - raw.transform[5],
          width: raw.width,
          fontSize: Math.abs(raw.transform[3]) || raw.height || 1,
          hasEOL: raw.hasEOL,
        });
      }

      const band = viewport.height * 0.08;
      const bandNumbers: string[] = [];
      for (const item of items) {
        const trimmed = item.str.trim();
        if (!/^[\d,.\s]+$/.test(trimmed) || !/\d/.test(trimmed)) continue;
        if (item.y <= band || item.y >= viewport.height - band) {
          bandNumbers.push(...numericTokens(trimmed));
        }
      }

      const annotationUrls: string[] = [];
      for (const ann of annotations as Array<{ subtype?: string; url?: string }>) {
        if (ann.subtype === "Link" && typeof ann.url === "string" && /^https?:/i.test(ann.url)) {
          annotationUrls.push(ann.url);
        }
      }

      pages.push({ text: joinRawItems(items), bandNumbers, annotationUrls });
      page.cleanup();
    }
  } finally {
    await doc.destroy();
  }
  return { pages };
}

// ---------------------------------------------------------------------------
// Running over files
// ---------------------------------------------------------------------------

export interface FidelityRow extends FidelityMetrics {
  file: string;
  status: string;
}

export async function fidelityForFile(
  path: string,
  convertOptions: Parameters<typeof convert>[1] = { includeMetadata: true, yamlFrontMatter: true },
): Promise<{ row: FidelityRow; markdown: string; layer: TextLayer }> {
  const bytes = new Uint8Array(await readFile(path));
  const layer = await extractTextLayer(bytes);
  const copy = bytes.slice();
  const result = await convert(copy.buffer, convertOptions);
  return {
    row: { file: basename(path), status: result.status, ...computeFidelity(layer, result.markdown) },
    markdown: result.markdown,
    layer,
  };
}

const pct = (v: number) => (v * 100).toFixed(1);

/** Markdown table for the evaluate reports (separate from the 9-dimension score). */
export function formatFidelityTable(rows: FidelityRow[]): string {
  const lines = [
    "| PDF | Word recall % | Word precision % | Fragments /10k | Numeric recall % | Links out / annot / bare | Link precision % | Space-before-punct /10k | Bold | Italic | Code fences |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  ];
  for (const r of rows) {
    lines.push(
      `| ${r.file} | ${pct(r.wordRecall)} | ${pct(r.wordPrecision)} | ${r.fragmentRatePer10k.toFixed(1)} | ${pct(r.numericRecall)} | ${r.outputLinks} / ${r.linkAnnotations} / ${r.bareUrls} | ${pct(r.linkPrecision)} | ${r.spaceBeforePunctPer10k.toFixed(1)} | ${r.boldSpans} | ${r.italicSpans} | ${r.codeFences} |`,
    );
  }
  return lines.join("\n");
}

export const FIDELITY_SECTION_HEADING = "## Text Fidelity";

/** Report section appended to the evaluate reports. Parsed by autoresearch/compare-results.ts. */
export function fidelityReportSection(rows: FidelityRow[]): string {
  return [
    FIDELITY_SECTION_HEADING,
    "",
    "Compared with the raw PDF.js text layer (`test-corpus/fidelity.ts`). Not part of the 9-dimension score.",
    "",
    formatFidelityTable(rows),
    "",
    formatTotals("Totals", totals(rows)),
  ].join("\n");
}

export interface FidelityTotals {
  files: number;
  meanWordRecall: number;
  meanWordPrecision: number;
  extraWords: number;
  meanNumericRecall: number;
  outputLinks: number;
  linkAnnotations: number;
  bareUrls: number;
  meanLinkPrecision: number;
  spaceBeforePunct: number;
  boldSpans: number;
  italicSpans: number;
  codeFences: number;
}

export function totals(rows: FidelityRow[]): FidelityTotals {
  const n = rows.length || 1;
  const sum = (f: (r: FidelityRow) => number) => rows.reduce((s, r) => s + f(r), 0);
  return {
    files: rows.length,
    meanWordRecall: sum((r) => r.wordRecall) / n,
    meanWordPrecision: sum((r) => r.wordPrecision) / n,
    extraWords: sum((r) => r.extraWords),
    meanNumericRecall: sum((r) => r.numericRecall) / n,
    outputLinks: sum((r) => r.outputLinks),
    linkAnnotations: sum((r) => r.linkAnnotations),
    bareUrls: sum((r) => r.bareUrls),
    meanLinkPrecision: sum((r) => r.linkPrecision) / n,
    spaceBeforePunct: sum((r) => r.spaceBeforePunct),
    boldSpans: sum((r) => r.boldSpans),
    italicSpans: sum((r) => r.italicSpans),
    codeFences: sum((r) => r.codeFences),
  };
}

export function formatTotals(label: string, t: FidelityTotals): string {
  return `${label}: ${t.files} files | word recall ${pct(t.meanWordRecall)}% | word precision ${pct(t.meanWordPrecision)}% (${t.extraWords} extra words) | numeric recall ${pct(t.meanNumericRecall)}% | links ${t.outputLinks} (annot ${t.linkAnnotations} + bare ${t.bareUrls}) precision ${pct(t.meanLinkPrecision)}% | space-before-punct ${t.spaceBeforePunct} | bold ${t.boldSpans} | italic ${t.italicSpans} | code fences ${t.codeFences}`;
}

// ---------------------------------------------------------------------------
// Baseline (ratchet) for the tracked corpus
// ---------------------------------------------------------------------------

export type FidelityBaseline = Record<
  string,
  Pick<FidelityMetrics, "wordRecall" | "numericRecall" | "linkPrecision" | "spaceBeforePunctPer10k"> &
    Partial<Pick<FidelityMetrics, "wordPrecision" | "fragmentRatePer10k">>
>;

export const BASELINE_PATH = resolve(fileURLToPath(new URL(".", import.meta.url)), "fidelity-baseline.json");

const round4 = (v: number) => Math.round(v * 10_000) / 10_000;

export function toBaseline(rows: FidelityRow[]): FidelityBaseline {
  const baseline: FidelityBaseline = {};
  for (const r of [...rows].sort((a, b) => a.file.localeCompare(b.file))) {
    if (r.status === "failed") continue;
    baseline[r.file] = {
      wordRecall: round4(r.wordRecall),
      numericRecall: round4(r.numericRecall),
      linkPrecision: round4(r.linkPrecision),
      spaceBeforePunctPer10k: Math.round(r.spaceBeforePunctPer10k * 10) / 10,
      wordPrecision: round4(r.wordPrecision),
      fragmentRatePer10k: Math.round(r.fragmentRatePer10k * 10) / 10,
    };
  }
  return baseline;
}

/** Ratchet tolerances: metrics may only improve, within measurement noise. Word recall and precision use `allowedWords`. */
export const RATCHET_TOLERANCE = {
  numericRecall: 0.0005,
  linkPrecision: 0.0005,
  spaceBeforePunctPer10k: 0.5,
  fragmentRatePer10k: 0.5,
} as const;

/** Words a PDF may lose against its baseline before the gate fails: max(3, 0.05% of the words). */
export const allowedWords = (words: number): number => Math.max(3, Math.round(0.0005 * words));

export interface FloorWaiver {
  file: string;
  metric: "wordRecall" | "wordPrecision";
  floor: number;
  reason: string;
  date: string;
}

/** Absolute floors: no PDF may sit below these for ever just because its baseline does. */
export const ABSOLUTE_FLOORS = { wordRecall: 0.99, wordPrecision: 0.99 } as const;

export const WAIVERS_PATH = resolve(fileURLToPath(new URL(".", import.meta.url)), "fidelity-waivers.json");
export const REGRESSIONS_LOG_PATH = resolve(fileURLToPath(new URL(".", import.meta.url)), "fidelity-regressions.log");

const pct2 = (v: number) => `${(v * 100).toFixed(2)}%`;

export function floorFailures(row: FidelityRow, waivers: readonly FloorWaiver[]): string[] {
  const failures: string[] = [];
  const metrics = [
    ["wordRecall", "word recall", row.wordRecall],
    ["wordPrecision", "word precision", row.wordPrecision],
  ] as const;
  for (const [metric, label, value] of metrics) {
    const waiver = waivers.find((w) => w.file === row.file && w.metric === metric);
    if (waiver) {
      if (value < waiver.floor) {
        failures.push(`${label} ${pct2(value)} is below the waived floor ${pct2(waiver.floor)} (${waiver.reason})`);
      }
    } else if (value < ABSOLUTE_FLOORS[metric]) {
      failures.push(`${label} ${pct2(value)} is below the floor ${pct2(ABSOLUTE_FLOORS[metric])}`);
    }
  }
  return failures;
}

const HIGHER_IS_BETTER = ["wordRecall", "numericRecall", "linkPrecision", "wordPrecision"] as const;
const LOWER_IS_BETTER = ["spaceBeforePunctPer10k", "fragmentRatePer10k"] as const;

/**
 * Merge a fresh run into the old baseline, keeping the better number for every metric.
 * A worse number is refused unless `allow` has a reason for that PDF. Files only in `fresh`
 * are added; files only in `old` are kept.
 */
export function mergeBaseline(
  old: FidelityBaseline,
  fresh: FidelityBaseline,
  allow: ReadonlyMap<string, string>,
): { baseline: FidelityBaseline; refused: string[]; allowed: string[] } {
  const baseline: FidelityBaseline = { ...old };
  const refused: string[] = [];
  const allowed: string[] = [];
  for (const [file, next] of Object.entries(fresh)) {
    const prev = old[file];
    if (!prev) {
      baseline[file] = { ...next };
      continue;
    }
    const merged: Record<string, number | undefined> = { ...prev };
    for (const [metrics, higher] of [[HIGHER_IS_BETTER, true], [LOWER_IS_BETTER, false]] as const) {
      for (const metric of metrics) {
        const was = (prev as Record<string, number | undefined>)[metric];
        const now = (next as Record<string, number | undefined>)[metric];
        if (now === undefined) continue;
        if (was === undefined || (higher ? now >= was : now <= was)) {
          merged[metric] = now;
        } else if (allow.has(file)) {
          merged[metric] = now;
          allowed.push(`${file} ${metric} ${was} -> ${now}`);
        } else {
          refused.push(`${file} ${metric} ${now} ${higher ? "<" : ">"} ${was}`);
        }
      }
    }
    baseline[file] = merged as FidelityBaseline[string];
  }
  return { baseline, refused, allowed };
}

export function ratchetFailures(row: FidelityRow, base: FidelityBaseline[string]): string[] {
  const failures: string[] = [];
  const lostWords = Math.round((base.wordRecall - row.wordRecall) * row.sourceWords);
  if (lostWords > allowedWords(row.sourceWords)) {
    failures.push(
      `word recall ${pct(row.wordRecall)}% < baseline ${pct(base.wordRecall)}% (${lostWords} words lost, ${allowedWords(row.sourceWords)} allowed)`,
    );
  }
  const extraAdded = base.wordPrecision === undefined ? 0 : Math.round((base.wordPrecision - row.wordPrecision) * row.outputWords);
  if (base.wordPrecision !== undefined && extraAdded > allowedWords(row.outputWords)) {
    failures.push(
      `word precision ${pct(row.wordPrecision)}% < baseline ${pct(base.wordPrecision)}% (${extraAdded} extra words, ${allowedWords(row.outputWords)} allowed)`,
    );
  }
  if (base.fragmentRatePer10k !== undefined && row.fragmentRatePer10k > base.fragmentRatePer10k + RATCHET_TOLERANCE.fragmentRatePer10k) {
    failures.push(`fragments ${row.fragmentRatePer10k.toFixed(1)}/10k > baseline ${base.fragmentRatePer10k.toFixed(1)}/10k`);
  }
  if (row.numericRecall < base.numericRecall - RATCHET_TOLERANCE.numericRecall) {
    failures.push(`numeric recall ${pct(row.numericRecall)}% < baseline ${pct(base.numericRecall)}%`);
  }
  if (row.linkPrecision < base.linkPrecision - RATCHET_TOLERANCE.linkPrecision) {
    failures.push(`link precision ${pct(row.linkPrecision)}% < baseline ${pct(base.linkPrecision)}%`);
  }
  if (row.spaceBeforePunctPer10k > base.spaceBeforePunctPer10k + RATCHET_TOLERANCE.spaceBeforePunctPer10k) {
    failures.push(
      `space-before-punct ${row.spaceBeforePunctPer10k.toFixed(1)}/10k > baseline ${base.spaceBeforePunctPer10k.toFixed(1)}/10k`,
    );
  }
  return failures;
}

/**
 * Run the ratchet over one shard of the tracked corpus (files whose sorted
 * index % shardCount === shard). Sharding lets vitest spread the corpus over
 * its worker threads. Returns the list of problems (empty when all pass).
 */
export async function ratchetShard(
  corpusDir: string,
  shard: number,
  shardCount: number,
): Promise<{ checked: number; problems: string[] }> {
  const baseline = JSON.parse(await readFile(BASELINE_PATH, "utf-8")) as FidelityBaseline;
  const waivers = JSON.parse(await readFile(WAIVERS_PATH, "utf-8").catch(() => "[]")) as FloorWaiver[];
  const files = (await listPdfs(corpusDir)).filter((_, i) => i % shardCount === shard);
  const problems: string[] = [];
  for (const file of files) {
    const { row, markdown, layer } = await fidelityForFile(file);
    const base = baseline[row.file];
    if (row.status === "failed") {
      // Scanned PDFs have no text layer; a baseline entry would mean conversion regressed.
      if (base) problems.push(`${row.file}: conversion failed but a baseline exists`);
      continue;
    }
    if (!base) {
      problems.push(`${row.file}: missing from fidelity-baseline.json`);
      continue;
    }
    for (const failure of ratchetFailures(row, base)) problems.push(`${row.file}: ${failure}`);
    for (const failure of floorFailures(row, waivers)) problems.push(`${row.file}: ${failure}`);
    // PDFs that print "**" themselves (Python/Haskell operators, footnote marks)
    // would trip the marker check on their own text, so it is skipped for them.
    if (!layer.pages.some((page) => page.text.includes("**"))) {
      for (const problem of emphasisMarkerProblems(markdown)) problems.push(`${row.file}: ${problem}`);
    }
    // Likewise, a literal `*` in the rendered output is a failed emphasis
    // marker only when the PDF prints no `*` of its own.
    if (!layer.pages.some((page) => page.text.includes("*"))) {
      for (const problem of literalMarkerProblems(markdown)) problems.push(`${row.file}: ${problem}`);
    }
  }
  return { checked: files.length, problems };
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

async function listPdfs(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir)).filter((f) => f.endsWith(".pdf")).sort().map((f) => join(dir, f));
  } catch {
    return [];
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const scriptDir = fileURLToPath(new URL(".", import.meta.url));
  let jsonOut: string | undefined;
  let saveMd: string | undefined;
  let updateBaseline = false;
  const allow = new Map<string, string>();
  let pendingAllow: string | undefined;
  const dirs: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--json") jsonOut = args[++i];
    else if (args[i] === "--save-md") saveMd = args[++i];
    else if (args[i] === "--update-baseline") updateBaseline = true;
    else if (args[i] === "--allow-regression") pendingAllow = args[++i];
    else if (args[i] === "--reason") {
      const reason = args[++i] ?? "";
      if (!pendingAllow) throw new Error("--reason must follow --allow-regression <pdf>");
      if (reason.trim().length < 10) throw new Error("--reason needs at least 10 characters");
      allow.set(pendingAllow, reason.trim());
      pendingAllow = undefined;
    }
    else dirs.push(resolve(args[i]));
  }
  if (dirs.length === 0) {
    dirs.push(...["real-pdfs", "blind-pdfs", "blind-pdfs-2", "blind-pdfs-3"].map((d) => join(scriptDir, d)));
  }

  const all: Record<string, FidelityRow[]> = {};
  for (const dir of dirs) {
    const files = await listPdfs(dir);
    if (files.length === 0) continue;
    const label = basename(dir);
    const rows: FidelityRow[] = [];
    for (const file of files) {
      try {
        const start = performance.now();
        const { row, markdown } = await fidelityForFile(file);
        rows.push(row);
        if (saveMd) {
          await mkdir(join(saveMd, label), { recursive: true });
          await writeFile(join(saveMd, label, basename(file).replace(/\.pdf$/, ".md")), markdown, "utf-8");
        }
        console.error(`  ${label}/${row.file}: ${Math.round(performance.now() - start)}ms`);
      } catch (err) {
        console.error(`  ${label}/${basename(file)}: ERROR ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    all[label] = rows;
    console.log(`\n## ${label}\n`);
    console.log(formatFidelityTable(rows));
    console.log(`\n${formatTotals(label, totals(rows))}`);
  }

  console.log("\n## Totals\n");
  for (const [label, rows] of Object.entries(all)) console.log(formatTotals(label, totals(rows)));

  if (jsonOut) await writeFile(jsonOut, JSON.stringify(all, null, 2) + "\n", "utf-8");
  if (pendingAllow) throw new Error("--allow-regression <pdf> needs a following --reason \"<text>\"");
  if (updateBaseline) {
    const rows = all["real-pdfs"];
    if (!rows) throw new Error("--update-baseline needs real-pdfs in the run");
    const old = JSON.parse(await readFile(BASELINE_PATH, "utf-8").catch(() => "{}")) as FidelityBaseline;
    const { baseline, refused, allowed } = mergeBaseline(old, toBaseline(rows), allow);
    await writeFile(BASELINE_PATH, JSON.stringify(baseline, null, 2) + "\n", "utf-8");
    console.log(`\nBaseline written to ${BASELINE_PATH}`);
    if (allowed.length > 0) {
      const date = new Date().toISOString().slice(0, 10);
      const lines = allowed.map((a) => `${date} ${a} reason: ${allow.get(a.split(" ")[0] ?? "") ?? ""}`);
      await appendFile(REGRESSIONS_LOG_PATH, `${lines.join("\n")}\n`, "utf-8");
      console.log(`Allowed regressions logged to ${REGRESSIONS_LOG_PATH}`);
    }
    if (refused.length > 0) {
      for (const r of refused) console.error(`refused: ${r}`);
      console.error("Worse numbers were not written. Use --allow-regression <pdf> --reason \"<text>\" if intended.");
      process.exit(1);
    }
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main().catch((err) => {
    console.error("Fatal error:", err);
    process.exit(1);
  });
}
