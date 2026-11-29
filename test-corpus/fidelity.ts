#!/usr/bin/env npx tsx
/**
 * Text-fidelity checks (no ground truth needed).
 *
 * Compares pdf2md's Markdown with the raw PDF.js text layer of the same PDF
 * (glyphs PDF.js cannot read are read from the font's glyph names, see glyph-text.ts):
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
import { buildHyphenVocabulary, lineEndHyphen, type HyphenVocabulary } from "../packages/core/src/detection";
import { getPdfjs } from "../packages/core/src/pdf-compat";
import { meanPageNid } from "../eval/metrics/text";
import { validityCounts, type ValidityRule } from "../eval/metrics/validity";
import { textProblems } from "../eval/gate";
import { CONTROL_CODE, readGlyphText, type FontFacts, type LayerItem } from "./glyph-text";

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
  /** http(s) link annotations with the text under them; wrapped links on consecutive lines are merged. */
  links: SourceLink[];
  /** Link annotations that go to a place in the document (no URL). */
  internalLinkAnnotations: number;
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
  /** Fraction (0–1) of output links paired with a PDF link or a URL printed in the text. `undefined` when the output has no links. */
  linkPrecision: number | undefined;
  /** Output links paired with no PDF link and whose URL is not printed in the text. */
  unsupportedLinks: number;
  /** Distinct addresses among the supported output links. Two links merged into one keep it; a dropped link lowers it. */
  supportedLinkUrls: number;
  /** Fraction (0–1) of PDF link annotations (wrapped links merged) found in the output. `undefined` when the PDF has none. */
  linkRecall: number | undefined;
  /** Fraction (0–1) of found links whose URL equals the PDF link's URL. `undefined` when none were found. */
  linkTargetAccuracy: number | undefined;
  /** Link annotations that point inside the document (no URL). */
  internalLinkAnnotations: number;
  /** http(s) link annotations in the PDF after wrapped links are merged. */
  sourceLinks: number;
  /** Markdown validity problems per rule (see eval/metrics/validity.ts). A rule with no problem is absent. */
  validity: Partial<Record<ValidityRule, number>>;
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
  /**
   * Mean word-level NID between each text-layer page and the Markdown of the same page (EV-11).
   * Only set when the per-page Markdown is given. The text layer is PDF.js order, not true reading
   * order, so this is a ratchet ("the order did not change"), not a quality score.
   */
  pageOrderNid?: number;
}

// ---------------------------------------------------------------------------
// Tokenisation helpers
// ---------------------------------------------------------------------------

const WORD_RE = /[\p{L}\p{N}]+/gu;
const NUMBER_RE = /\d(?:[\d,.]*\d)?/g;
const URL_RE = /https?:\/\/[^\s<>()[\]{}"']+/g;

function normalizeText(text: string): string {
  // NFKC maps the Kangxi radicals but not U+2ED4 (a CJK Radicals Supplement
  // code point). The converter writes it as the ordinary character (TX-10), so
  // apply the same mapping to the text layer, or "入门指南" would count as lost.
  return text.normalize("NFKC").replace(/\u2ED4/g, "\u95E8").toLowerCase();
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
// Links
// ---------------------------------------------------------------------------

export interface SourceLink {
  url: string;
  /** Text under the link annotation in the PDF; empty for an image link. */
  anchor: string;
}

export interface LinkScore {
  sourceLinks: number;
  outputLinks: number;
  found: number;
  linkRecall: number | undefined;
  linkTargetAccuracy: number | undefined;
  linkPrecision: number | undefined;
  /** Output links with no support in the PDF (see `FidelityMetrics.unsupportedLinks`). */
  unsupportedLinks: number;
  /** Distinct addresses among the supported output links (see `FidelityMetrics.supportedLinkUrls`). */
  supportedLinkUrls: number;
}

/** Token F1 of two link texts: harmonic mean of the share of each side's words found in the other. */
function anchorSimilarity(sourceAnchor: string, outputText: string): number {
  const a = wordTokens(stripMarkdown(sourceAnchor));
  const b = wordTokens(stripMarkdown(outputText));
  if (a.length === 0 || b.length === 0) return 0;
  const left = counts(a);
  let shared = 0;
  for (const token of b) {
    const n = left.get(token) ?? 0;
    if (n > 0) {
      left.set(token, n - 1);
      shared++;
    }
  }
  if (shared === 0) return 0;
  const precision = shared / b.length;
  const recall = shared / a.length;
  return (2 * precision * recall) / (precision + recall);
}

const ANCHOR_MATCH = 0.6;

/**
 * Score the output's links against the PDF's link annotations.
 * Each source link is paired with at most one output link and vice versa: first an unused output link with
 * similar text and the same URL, then the unused output link with the most similar text. A link with no
 * anchor text (an image link) pairs by equal URL only.
 */
export function scoreLinks(
  source: readonly SourceLink[],
  output: ReadonlyArray<{ text: string; url: string }>,
  sourceText: string,
): LinkScore {
  const used = new Set<number>();
  let found = 0;
  let sameTarget = 0;
  for (const link of source) {
    const key = normalizeUrl(link.url);
    let best = -1;
    let bestScore = -1;
    output.forEach((out, i) => {
      if (used.has(i)) return;
      const sameUrl = normalizeUrl(out.url) === key;
      let score: number;
      if (link.anchor.trim() === "") score = sameUrl ? 1 : 0;
      else score = anchorSimilarity(link.anchor, out.text);
      if (score < ANCHOR_MATCH) return;
      const rank = score + (sameUrl ? 10 : 0);
      if (rank > bestScore) {
        bestScore = rank;
        best = i;
      }
    });
    if (best === -1) continue;
    used.add(best);
    found++;
    if (normalizeUrl(output[best]?.url ?? "") === key) sameTarget++;
  }
  const printed = new Set((sourceText.match(URL_RE) ?? []).map(normalizeUrl));
  let acceptable = used.size;
  const supportedUrls = new Set<string>();
  output.forEach((out, i) => {
    const paired = used.has(i);
    if (!paired && printed.has(normalizeUrl(out.url))) acceptable++;
    if (paired || printed.has(normalizeUrl(out.url))) supportedUrls.add(normalizeUrl(out.url));
  });
  return {
    sourceLinks: source.length,
    outputLinks: output.length,
    found,
    linkRecall: source.length === 0 ? undefined : found / source.length,
    linkTargetAccuracy: found === 0 ? undefined : sameTarget / found,
    linkPrecision: output.length === 0 ? undefined : acceptable / output.length,
    unsupportedLinks: output.length - acceptable,
    supportedLinkUrls: supportedUrls.size,
  };
}

/** A link annotation rectangle in viewport space (origin top-left, y down), with the text under it. */
export interface RawLinkAnnotation {
  url: string;
  anchor: string;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

/**
 * Merge annotations with the same URL that sit on consecutive lines (vertical gap under 1.5 line heights):
 * a link that wraps over two lines is two annotations in the PDF and one link in the output.
 */
export function mergeWrappedLinks(annotations: readonly RawLinkAnnotation[]): SourceLink[] {
  const sorted = [...annotations].sort((a, b) => a.minY - b.minY || a.minX - b.minX);
  const merged: RawLinkAnnotation[] = [];
  for (const ann of sorted) {
    const previous = [...merged].reverse().find((m) => normalizeUrl(m.url) === normalizeUrl(ann.url));
    const height = Math.max(ann.maxY - ann.minY, 1);
    if (previous && ann.minY >= previous.minY && ann.minY - previous.maxY < 1.5 * Math.max(height, previous.maxY - previous.minY)) {
      previous.anchor = `${previous.anchor} ${ann.anchor}`.trim();
      previous.maxY = Math.max(previous.maxY, ann.maxY);
      previous.minX = Math.min(previous.minX, ann.minX);
      previous.maxX = Math.max(previous.maxX, ann.maxX);
    } else {
      merged.push({ ...ann });
    }
  }
  return merged.map((m) => ({ url: m.url, anchor: m.anchor }));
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
  // Backslash escapes (IN-1) are not words: compare the characters they show.
  text = text.replace(/\\([!-\/:-@\[-`{-~])/g, "$1");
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

/** Spaces before punctuation in prose. Fenced and inline code are skipped: code spacing is not prose spacing. */
export function countSpaceBeforePunct(markdown: string): number {
  let inFence = false;
  let count = 0;
  for (const line of markdown.split("\n")) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    count += (line.replace(/`[^`]*`/g, "").match(/[a-z] [.,;:)]/g) ?? []).length;
  }
  return count;
}

/**
 * Characters PDF.js could not turn into text: control codes and U+FFFD
 * (`unreadable`) and private-use characters (`privateUse`). `extractTextLayer`
 * has already read the control codes the font names, so what is counted here
 * is what nothing in the PDF names. The converter may still hold text for some
 * of them from its own tables (private-use symbols); that text counts as extra.
 */
const UNREADABLE_GLYPH = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F-\x9F\uFFFD]/g;
const PRIVATE_USE_GLYPH = /[\uE000-\uF8FF]/g;

export function lostGlyphCounts(text: string): { unreadable: number; privateUse: number } {
  return {
    unreadable: (text.match(UNREADABLE_GLYPH) ?? []).length,
    privateUse: (text.match(PRIVATE_USE_GLYPH) ?? []).length,
  };
}

export function countLostGlyphs(text: string): number {
  const { unreadable, privateUse } = lostGlyphCounts(text);
  return unreadable + privateUse;
}

// ---------------------------------------------------------------------------
// Metrics
// ---------------------------------------------------------------------------

/** A word split across a line break: the text before the hyphen, and the start of the next line. */
const LINE_END_HYPHEN = /(\S{0,64}\p{L})-[ \t]*\n\s*(\p{Ll}\S*)/gu;

/**
 * Join words the PDF hyphenated across a line break ("con-\ngress" → "congress"),
 * as the converter's own hyphen repair does (`lineEndHyphen`), so a correctly rejoined
 * word in the output is not counted as two missing fragments, and a hyphen the
 * converter rightly keeps ("state-of-the-\nart", "low-\nand middle-income") is not
 * counted as extra words.
 *
 * With `outputTokens`, a word is joined only if the output holds the joined word
 * (one use per occurrence) or has neither half. Otherwise the halves stay apart,
 * as in the text layer: on a two-column page the converter may not be able to bring them
 * together, and that is a reading-order fault, not a spelling fault.
 */
export function dehyphenateLineBreaks(
  text: string,
  vocab?: HyphenVocabulary,
  outputTokens?: Map<string, number>,
): string {
  if (outputTokens) {
    // Words the source holds outside any line-end hyphen use the output's tokens first.
    for (const token of wordTokens(text.replace(LINE_END_HYPHEN, " "))) {
      const left = outputTokens.get(token) ?? 0;
      if (left > 0) outputTokens.set(token, left - 1);
    }
  }
  return text.replace(LINE_END_HYPHEN, (whole, stem: string, after: string) => {
    const joined = lineEndHyphen(`${stem}-`, after, vocab);
    if (!joined) return whole;
    const result = `${stem}${joined.hyphen ? "-" : ""}${joined.space ? " " : ""}${after}`;
    if (outputTokens && !joined.hyphen && !joined.space) {
      const word = wordTokens(result).join("");
      const left = outputTokens.get(word) ?? 0;
      if (left > 0) outputTokens.set(word, left - 1);
      else {
        // Not joined in the output. Keep the halves only if the output has both; if it has neither, the word is lost whole.
        const first = wordTokens(stem).pop();
        const second = wordTokens(after)[0];
        if (first && second && (outputTokens.get(first) ?? 0) > 0 && (outputTokens.get(second) ?? 0) > 0) return whole;
      }
    }
    return result;
  });
}

/** Validity counts, except that U+FFFD is not a problem when it stands for glyphs the text layer lost. */
function validityExcusingLostGlyphs(markdown: string, lostGlyphs: number): Partial<Record<ValidityRule, number>> {
  const counts = validityCounts(markdown);
  if (counts["replacement-character"] !== undefined && (markdown.match(/\uFFFD/g) ?? []).length <= lostGlyphs) {
    delete counts["replacement-character"];
  }
  return counts;
}

/**
 * @param pages Markdown of each page, in page order, one per text-layer page. Adds `pageOrderNid`.
 */
export function computeFidelity(layer: TextLayer, markdown: string, pages?: readonly string[]): FidelityMetrics {
  const sourceText = layer.pages.map((p) => p.text).join("\n");
  const bodyText = stripMarkdown(markdown);

  const outputWordTokens = wordTokens(bodyText);
  const sourceWordTokens = wordTokens(
    dehyphenateLineBreaks(sourceText, buildHyphenVocabulary([{ str: sourceText.replace(/\s+/g, " ") }]), counts(outputWordTokens)),
  );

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

  // Links: annotations (wrapped links merged) and bare URLs in the text layer against the output's links.
  let linkAnnotations = 0;
  let bareUrls = 0;
  let internalLinkAnnotations = 0;
  for (const page of layer.pages) {
    linkAnnotations += page.annotationUrls.length;
    bareUrls += (page.text.match(URL_RE) ?? []).length;
    internalLinkAnnotations += page.internalLinkAnnotations;
  }
  const outputLinks = extractMarkdownLinks(markdown.replace(/^---\n[\s\S]*?\n---\n?/, "")).filter((l) =>
    /^https?:\/\//i.test(l.url),
  );
  const linkScore = scoreLinks(layer.pages.flatMap((p) => p.links), outputLinks, sourceText);

  // Each glyph the text layer lost may have been read from the font: excuse that many short extra tokens, by kind.
  // Lost glyphs excuse U+FFFD in the output (below), never extra words: see the tests.
  const lostGlyphs = countLostGlyphs(sourceText);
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
    outputLinks: outputLinks.length,
    linkPrecision: linkScore.linkPrecision,
    unsupportedLinks: linkScore.unsupportedLinks,
    supportedLinkUrls: linkScore.supportedLinkUrls,
    linkRecall: linkScore.linkRecall,
    linkTargetAccuracy: linkScore.linkTargetAccuracy,
    internalLinkAnnotations,
    sourceLinks: linkScore.sourceLinks,
    validity: validityExcusingLostGlyphs(markdown, lostGlyphs),
    outputWords,
    spaceBeforePunct,
    spaceBeforePunctPer10k: outputWords === 0 ? 0 : (spaceBeforePunct / outputWords) * 10_000,
    boldSpans: countBoldSpans(markdown),
    italicSpans: countItalicSpans(markdown),
    codeFences: countCodeFences(markdown),
    wordPrecision,
    extraWords: extra.length,
    fragmentRatePer10k,
    ...(pages === undefined
      ? {}
      : {
          pageOrderNid: meanPageNid(
            layer.pages.map((p) => wordTokens(p.text)),
            pages.map((p) => wordTokens(stripMarkdown(p))),
          ).mean,
        }),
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

/** What the oracle reads of a font PDF.js has loaded. The fonts of a page are there once its operator list is built. */
function fontFacts(objs: { has(id: string): boolean; get(id: string): unknown }, id: string): FontFacts | undefined {
  if (!objs.has(id)) return undefined;
  const font: unknown = objs.get(id);
  if (typeof font !== "object" || font === null) return undefined;
  const { differences, fontMatrix } = font as { differences?: unknown; fontMatrix?: unknown };
  const unit: unknown = Array.isArray(fontMatrix) ? fontMatrix[0] : undefined;
  return { names: Array.isArray(differences) ? differences : [], unit: typeof unit === "number" && unit > 0 ? unit : 0.001 };
}

/**
 * The text layer the output is checked against. It is the raw PDF.js text
 * layer, except that glyphs PDF.js could not read are read from the PDF where
 * the PDF says what they are (see `glyph-text.ts`). Text the converter recovers
 * the same way is then source text: dropping it costs recall, and inventing it
 * costs precision.
 */
export async function extractTextLayer(data: Uint8Array): Promise<TextLayer> {
  const { getDocument, OPS } = await getPdfjs();
  // Always hand PDF.js its own copy: it may detach the buffer it is given.
  // `fontExtraProperties` makes PDF.js keep each font's code-to-glyph-name list.
  const doc = await getDocument({ data: new Uint8Array(data), useSystemFonts: true, fontExtraProperties: true }).promise;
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
      // Centre of each item in PDF user space, the space annotation rectangles are in.
      const centres: Array<[number, number]> = [];
      let textItems: LayerItem[] = [];
      for (const raw of content.items) {
        if ("str" in raw) textItems.push({ str: raw.str, fontName: raw.fontName, transform: raw.transform as number[], width: raw.width, height: raw.height, hasEOL: raw.hasEOL });
      }
      // Only a page with unread glyphs pays for an operator list.
      if (textItems.some((item) => CONTROL_CODE.test(item.str))) {
        try {
          const ops = await page.getOperatorList();
          textItems = readGlyphText(
            textItems,
            ops,
            { setFont: OPS.setFont, showText: OPS.showText, beginAnnotation: OPS.beginAnnotation, endAnnotation: OPS.endAnnotation },
            (id) => fontFacts(page.commonObjs, id),
          );
        } catch {
          // No operator list, no glyph names: the page keeps its control codes, which count as lost glyphs.
        }
      }
      for (const raw of textItems) {
        if (raw.str.length === 0 && !raw.hasEOL) continue;
        const [a = 1, b = 0, c = 0, d = 1, e = 0, f = 0] = raw.transform as number[];
        const along = Math.hypot(a, b) || 1;
        const up = Math.hypot(c, d) || 1;
        // Half the width along the baseline, then 0.3 of the font height up from it.
        const half = raw.width / 2;
        const rise = (Math.abs(d) || raw.height || 1) * 0.3;
        centres.push([e + (a / along) * half + (c / up) * rise, f + (b / along) * half + (d / up) * rise]);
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
      const rawLinks: RawLinkAnnotation[] = [];
      let internalLinkAnnotations = 0;
      for (const ann of annotations as Array<{ subtype?: string; url?: string; dest?: unknown; rect?: number[] }>) {
        if (ann.subtype !== "Link") continue;
        if (typeof ann.url === "string" && /^https?:/i.test(ann.url)) {
          annotationUrls.push(ann.url);
          if (!ann.rect || ann.rect.length < 4) continue;
          // The text under the link is found in PDF user space: the rectangle and the text matrices are
          // both in it, whatever the page rotation or crop box. (The item positions above are not viewport
          // positions on a rotated page or a page whose crop box does not start at 0 0.)
          const [rx1 = 0, ry1 = 0, rx2 = 0, ry2 = 0] = ann.rect;
          const anchor = items
            .filter((item, index) => {
              const [cx, cy] = centres[index] ?? [NaN, NaN];
              return (
                item.str.trim() !== "" &&
                cx >= Math.min(rx1, rx2) && cx <= Math.max(rx1, rx2) &&
                cy >= Math.min(ry1, ry2) && cy <= Math.max(ry1, ry2)
              );
            })
            .map((item) => item.str.trim())
            .join(" ");
          // Rectangle in viewport space (rotation applied, origin top-left, y down), for merging wrapped links.
          const [x1, y1, x2, y2] = viewport.convertToViewportRectangle(ann.rect) as number[];
          const minX = Math.min(x1 ?? 0, x2 ?? 0);
          const maxX = Math.max(x1 ?? 0, x2 ?? 0);
          const minY = Math.min(y1 ?? 0, y2 ?? 0);
          const maxY = Math.max(y1 ?? 0, y2 ?? 0);
          rawLinks.push({ url: ann.url, anchor, minX, maxX, minY, maxY });
        } else if (ann.dest !== undefined && ann.dest !== null) {
          internalLinkAnnotations++;
        }
      }

      pages.push({
        text: joinRawItems(items),
        bandNumbers,
        annotationUrls,
        links: mergeWrappedLinks(rawLinks),
        internalLinkAnnotations,
      });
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
): Promise<{ row: FidelityRow; markdown: string; layer: TextLayer; pages?: string[] }> {
  const bytes = new Uint8Array(await readFile(path));
  const layer = await extractTextLayer(bytes);
  const copy = bytes.slice();
  const result = await convert(copy.buffer, { ...convertOptions, perPage: true });
  // One conversion serves both scores. Page order metrics need Markdown for every text-layer page.
  const byNumber = new Map((result.pages ?? []).map((p) => [p.pageNumber, p.markdown]));
  const pages = layer.pages.map((_, i) => byNumber.get(i + 1));
  const allPages = pages.every((p): p is string => p !== undefined);
  return {
    row: {
      file: basename(path),
      status: result.status,
      ...computeFidelity(layer, result.markdown, allPages ? (pages as string[]) : undefined),
    },
    markdown: result.markdown,
    layer,
    ...(allPages ? { pages: pages as string[] } : {}),
  };
}

const pct = (v: number) => (v * 100).toFixed(1);
const pctOrDash = (v: number | undefined) => (v === undefined ? "–" : pct(v));

/** Markdown table for the evaluate reports (separate from the 9-dimension score). */
export function formatFidelityTable(rows: FidelityRow[]): string {
  const lines = [
    "| PDF | Word recall % | Numeric recall % | Links out / annot / bare | Link precision % | Space-before-punct /10k | Bold | Italic | Code fences | Word precision % | Fragments /10k | Link recall % | Link target accuracy % |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  ];
  for (const r of rows) {
    lines.push(
      `| ${r.file} | ${pct(r.wordRecall)} | ${pct(r.numericRecall)} | ${r.outputLinks} / ${r.linkAnnotations} / ${r.bareUrls} | ${pctOrDash(r.linkPrecision)} | ${r.spaceBeforePunctPer10k.toFixed(1)} | ${r.boldSpans} | ${r.italicSpans} | ${r.codeFences} | ${pct(r.wordPrecision)} | ${r.fragmentRatePer10k.toFixed(1)} | ${pctOrDash(r.linkRecall)} | ${pctOrDash(r.linkTargetAccuracy)} |`,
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
  /** Pooled over all PDFs: found links / PDF link annotations (wrapped links merged). `undefined` when no PDF has links. */
  pooledLinkRecall: number | undefined;
  spaceBeforePunct: number;
  boldSpans: number;
  italicSpans: number;
  codeFences: number;
}

const meanDefined = (xs: Array<number | undefined>): number | undefined => {
  const defined = xs.filter((x): x is number => x !== undefined);
  return defined.length === 0 ? undefined : defined.reduce((a, b) => a + b, 0) / defined.length;
};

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
    meanLinkPrecision: meanDefined(rows.map((r) => r.linkPrecision)) ?? 1,
    pooledLinkRecall:
      sum((r) => r.sourceLinks) === 0 ? undefined : sum((r) => (r.linkRecall ?? 0) * r.sourceLinks) / sum((r) => r.sourceLinks),
    spaceBeforePunct: sum((r) => r.spaceBeforePunct),
    boldSpans: sum((r) => r.boldSpans),
    italicSpans: sum((r) => r.italicSpans),
    codeFences: sum((r) => r.codeFences),
  };
}

export function formatTotals(label: string, t: FidelityTotals): string {
  return `${label}: ${t.files} files | word recall ${pct(t.meanWordRecall)}% | word precision ${pct(t.meanWordPrecision)}% (${t.extraWords} extra words) | numeric recall ${pct(t.meanNumericRecall)}% | links ${t.outputLinks} (annot ${t.linkAnnotations} + bare ${t.bareUrls}) precision ${pct(t.meanLinkPrecision)}% recall ${pctOrDash(t.pooledLinkRecall)}% | space-before-punct ${t.spaceBeforePunct} | bold ${t.boldSpans} | italic ${t.italicSpans} | code fences ${t.codeFences}`;
}

// ---------------------------------------------------------------------------
// Baseline (ratchet) for the tracked corpus
// ---------------------------------------------------------------------------

export type FidelityBaseline = Record<
  string,
  Pick<FidelityMetrics, "wordRecall" | "numericRecall" | "spaceBeforePunctPer10k"> &
    Partial<Pick<FidelityMetrics, "wordPrecision" | "fragmentRatePer10k" | "linkPrecision" | "unsupportedLinks" | "supportedLinkUrls" | "linkRecall" | "linkTargetAccuracy" | "validity" | "pageOrderNid">>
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
      spaceBeforePunctPer10k: Math.round(r.spaceBeforePunctPer10k * 10) / 10,
      wordPrecision: round4(r.wordPrecision),
      fragmentRatePer10k: Math.round(r.fragmentRatePer10k * 10) / 10,
      unsupportedLinks: r.unsupportedLinks,
      supportedLinkUrls: r.supportedLinkUrls,
      validity: { ...r.validity },
    };
    // JSON has no undefined: omit a link metric that has nothing to measure.
    if (r.linkPrecision !== undefined) baseline[r.file].linkPrecision = round4(r.linkPrecision);
    if (r.linkRecall !== undefined) baseline[r.file].linkRecall = round4(r.linkRecall);
    if (r.linkTargetAccuracy !== undefined) baseline[r.file].linkTargetAccuracy = round4(r.linkTargetAccuracy);
    if (r.pageOrderNid !== undefined) baseline[r.file].pageOrderNid = round4(r.pageOrderNid);
  }
  return baseline;
}

/** Ratchet tolerances: metrics may only improve, within measurement noise. Word recall and precision use `allowedWords`. */
export const RATCHET_TOLERANCE = {
  numericRecall: 0.0005,
  linkPrecision: 0.0005,
  linkRecall: 0.0005,
  linkTargetAccuracy: 0.0005,
  spaceBeforePunctPer10k: 0.5,
  fragmentRatePer10k: 0.5,
  pageOrderNid: 0.01,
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

const HIGHER_IS_BETTER = ["wordRecall", "numericRecall", "linkPrecision", "linkRecall", "linkTargetAccuracy", "wordPrecision", "supportedLinkUrls", "pageOrderNid"] as const;
const LOWER_IS_BETTER = ["spaceBeforePunctPer10k", "fragmentRatePer10k", "unsupportedLinks"] as const;
const LINK_METRICS = ["linkPrecision", "linkRecall", "linkTargetAccuracy"] as const;
const REQUIRED_IN_BASELINE = ["wordRecall", "numericRecall", "spaceBeforePunctPer10k"] as const;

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
    const merged: Record<string, unknown> = { ...prev };
    let linkPrecisionRefused = false;
    for (const [metrics, higher] of [[HIGHER_IS_BETTER, true], [LOWER_IS_BETTER, false]] as const) {
      for (const metric of metrics) {
        const recorded = (prev as unknown as Record<string, number | undefined>)[metric];
        const now = (next as unknown as Record<string, number | undefined>)[metric];
        const isLinkMetric = (LINK_METRICS as readonly string[]).includes(metric);
        if (now === undefined) {
          // A link metric with nothing left to measure (every link gone) is worse than any number:
          // the ratchet fails on it, so the baseline may only drop it when the regression is allowed.
          if (!isLinkMetric || recorded === undefined) continue;
          if (allow.has(file)) {
            delete merged[metric];
            allowed.push(`${file} ${metric} ${recorded} -> none`);
          } else {
            refused.push(`${file} ${metric} none < ${recorded}`);
          }
          continue;
        }
        // No link precision in the old baseline means its output had no links: nothing was wrong, so 1.
        const was = recorded ?? (metric === "linkPrecision" ? 1 : undefined);
        if (was === undefined || (higher ? now >= was : now <= was)) {
          merged[metric] = now;
        } else if (allow.has(file)) {
          merged[metric] = now;
          allowed.push(`${file} ${metric} ${was} -> ${now}`);
        } else {
          refused.push(`${file} ${metric} ${now} ${higher ? "<" : ">"} ${was}`);
          if (metric === "linkPrecision") linkPrecisionRefused = true;
        }
      }
    }
    // A baseline with no count judges link precision by the rate alone. When the lower rate
    // was refused, the count is not added: it would excuse that same rate at the next run.
    if (prev.unsupportedLinks === undefined && linkPrecisionRefused) delete merged.unsupportedLinks;
    if (prev.supportedLinkUrls === undefined && linkPrecisionRefused) delete merged.supportedLinkUrls;
    // Validity counts: lower is better, per rule. A rule missing from the baseline counts as 0.
    if (next.validity) {
      const rules = new Set([...Object.keys(prev.validity ?? {}), ...Object.keys(next.validity)]) as Set<ValidityRule>;
      const validity: Partial<Record<ValidityRule, number>> = {};
      for (const rule of rules) {
        const was = prev.validity?.[rule] ?? 0;
        const now = next.validity[rule] ?? 0;
        let value = now;
        if (prev.validity !== undefined && now > was) {
          if (allow.has(file)) allowed.push(`${file} validity ${rule} ${was} -> ${now}`);
          else {
            refused.push(`${file} validity ${rule} ${now} > ${was}`);
            value = was;
          }
        }
        if (value > 0) validity[rule] = value;
      }
      merged.validity = validity;
    }
    baseline[file] = merged as FidelityBaseline[string];
  }
  return { baseline, refused, allowed };
}

export function ratchetFailures(row: FidelityRow, base: FidelityBaseline[string]): string[] {
  const failures: string[] = [];
  // The baseline is hand-editable JSON. A missing or non-numeric value would make every comparison
  // below false (NaN), so the PDF would pass whatever its output.
  for (const metric of [...HIGHER_IS_BETTER, ...LOWER_IS_BETTER]) {
    const value: unknown = (base as Record<string, unknown> | undefined)?.[metric];
    const required = (REQUIRED_IN_BASELINE as readonly string[]).includes(metric);
    if (typeof value === "number" ? !Number.isFinite(value) : value !== undefined || required) {
      failures.push(`baseline has no ${metric} (found ${JSON.stringify(value)}): refresh fidelity-baseline.json`);
    }
  }
  if (failures.length > 0) return failures;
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
  for (const [metric, label, none] of [
    ["linkRecall", "link recall", "no links found"],
    ["linkTargetAccuracy", "link target accuracy", "no links found"],
    ["linkPrecision", "link precision", "no links output"],
  ] as const) {
    const was = base[metric];
    const now = row[metric];
    if (was === undefined) {
      // The baseline output had no links. A first link that the PDF does not have is new damage.
      if (metric === "linkPrecision" && now !== undefined && now < 1 - RATCHET_TOLERANCE.linkPrecision) {
        failures.push(`${label} ${pct(now)}% < 100.0% (the baseline output had no links)`);
      }
      continue;
    }
    if (now === undefined) failures.push(`${label}: baseline ${pct(was)}%, now ${none}`);
    else if (now < was - RATCHET_TOLERANCE[metric]) {
      // Two good links merged into one lower the rate with no new bad link and no address lost:
      // judge the counts. Dropped links lose addresses, so they still fail.
      const noNewBadLink =
        metric === "linkPrecision" &&
        base.unsupportedLinks !== undefined &&
        base.supportedLinkUrls !== undefined &&
        row.unsupportedLinks <= base.unsupportedLinks &&
        row.supportedLinkUrls >= base.supportedLinkUrls;
      if (!noNewBadLink) failures.push(`${label} ${pct(now)}% < baseline ${pct(was)}%`);
    }
  }
  if (base.unsupportedLinks !== undefined && row.unsupportedLinks > base.unsupportedLinks) {
    failures.push(`unsupported links ${row.unsupportedLinks} > baseline ${base.unsupportedLinks}`);
  }
  if (base.pageOrderNid !== undefined) {
    // A run with no Markdown per page has no score. That is a failure, like a link metric with no links.
    if (row.pageOrderNid === undefined) {
      failures.push(`page order NID: baseline ${base.pageOrderNid.toFixed(4)}, now not measured (no Markdown for every page)`);
    } else if (row.pageOrderNid < base.pageOrderNid - RATCHET_TOLERANCE.pageOrderNid) {
      failures.push(`page order NID ${row.pageOrderNid.toFixed(4)} < baseline ${base.pageOrderNid.toFixed(4)}`);
    }
  }
  if (base.validity) {
    const rules = new Set([...Object.keys(base.validity), ...Object.keys(row.validity)]) as Set<ValidityRule>;
    for (const rule of rules) {
      const was = base.validity[rule] ?? 0;
      const now = row.validity[rule] ?? 0;
      if (now > was) failures.push(`validity ${rule}: ${now} > baseline ${was}`);
    }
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
    const { row, markdown, layer, pages } = await fidelityForFile(file);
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
    for (const problem of textProblems({ file: row.file, layer, markdown, pages, baseline: base })) problems.push(`${row.file}: ${problem}`);
    for (const failure of floorFailures(row, waivers)) problems.push(`${row.file}: ${failure}`);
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
