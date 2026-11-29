/**
 * The kind of text a page has (AP-13). Only `garbled` and `text` are decided
 * so far; `scanned`, `mixed` and `empty` need the page's images and are not
 * detected yet.
 */
export type PageTextStatus = "text" | "scanned" | "mixed" | "garbled" | "empty";

export interface PageStatus {
  /** 1-based page number in the document. */
  pageNumber: number;
  status: PageTextStatus;
  /** Characters in the page's text layer, not counting white space. */
  charCount: number;
}

/** A page needs at least this many characters before its status can be `garbled`. */
export const SCAN_MAX_CHARS = 20;
/** The share of unreadable characters (U+FFFD, private use, controls) from which a page is `garbled`. */
export const GARBLED_MIN_SHARE = 0.3;

export interface PageFacts {
  /** Non-white-space characters in the page's text layer. */
  charCount: number;
  /** Share of those characters that are unreadable, from 0 to 1. */
  badShare: number;
}

/** Decide a page's status from its facts. Pure, so the rules can be tested in a table. */
export function classifyPage(facts: PageFacts): PageTextStatus {
  if (facts.charCount >= SCAN_MAX_CHARS && facts.badShare >= GARBLED_MIN_SHARE) return "garbled";
  return "text";
}

/** `[2, 3, 4, 9]` gives `"2-4, 9"`. Sorts and drops duplicates. */
export function formatPageRanges(pages: readonly number[]): string {
  const sorted = [...new Set(pages)].sort((a, b) => a - b);
  const parts: string[] = [];
  for (let i = 0; i < sorted.length; ) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j++;
    parts.push(j > i ? `${sorted[i]}-${sorted[j]}` : String(sorted[i]));
    i = j + 1;
  }
  return parts.join(", ");
}

const NON_SPACE = /\S/gu;
const UNREADABLE = /[\uFFFD\uE000-\uF8FF\u0000-\u0008\u000E-\u001F]/gu;

/** Count the non-white-space characters of `text`, and how many of them are unreadable. */
export function countCharacters(text: string): { charCount: number; badCharCount: number } {
  return {
    charCount: text.match(NON_SPACE)?.length ?? 0,
    badCharCount: text.match(UNREADABLE)?.length ?? 0,
  };
}

/** `[11, 12, 13, 15]` gives `"pages 11-13, 15"`; one page gives `"page 11"`. */
export function describePages(pages: readonly number[]): string {
  return `${new Set(pages).size === 1 ? "page" : "pages"} ${formatPageRanges(pages)}`;
}

/** The `garbled_text` warning text for the pages that came out as unreadable symbols. */
export function garbledPagesMessage(pages: readonly number[]): string {
  const one = new Set(pages).size === 1;
  return `${one ? "Page" : "Pages"} ${formatPageRanges(pages)} ${one ? "uses" : "use"} a font with no usable character map, so ${one ? "its" : "their"} text came out as unreadable symbols. OCR of those pages is the only fix.`;
}
