/**
 * Finds superlatives and comparisons in public copy. A phrase found here must be
 * allowed by a proven claim in eval/scorecard.json, or the claims test fails.
 *
 * Words of a phrase may be separated by any white space, because wrapped Markdown
 * and JSX text put a line break inside a phrase and the page still shows it.
 */
const SUPERLATIVES =
  /\b(fastest|smallest|lightest|most\s+accurate|most\s+reliable|best|the\s+only|better\s+than|faster\s+than|smaller\s+than|more\s+accurate\s+than|state[-\s]+of[-\s]+the[-\s]+art|world[-\s]+class|number\s+one|unmatched|unbeatable)\b/gi;

/**
 * Uses of "best" that claim nothing. Add to this list only with a reviewer's agreement.
 * "the best for" is a claim, so "best for" is harmless only without "the" before it.
 */
const HARMLESS = /\b(best[-\s]+effort|(?<!\bthe\s+)best\s+for|works\s+best|best\s+read|best\s+practices?)\b/gi;

/** Phrases found, in lower case, with each run of white space as one space. */
export function findClaims(text: string): string[] {
  const cleaned = text.replace(HARMLESS, " ");
  return [...cleaned.matchAll(SUPERLATIVES)].map((match) => match[0].toLowerCase().replace(/\s+/g, " "));
}
