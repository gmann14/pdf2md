/**
 * Finds superlatives and comparisons in public copy. A phrase found here must be
 * allowed by a proven claim in eval/scorecard.json, or the claims test fails.
 */
const SUPERLATIVES =
  /\b(fastest|smallest|lightest|most accurate|most reliable|best|the only|better than|faster than|smaller than|more accurate than|state[- ]of[- ]the[- ]art|world[- ]class|number one|unmatched|unbeatable)\b/gi;

/** Uses of "best" that claim nothing. Add to this list only with a reviewer's agreement. */
const HARMLESS = /\b(best[- ]effort|best for|works best|best read|best practices?)\b/gi;

export function findClaims(text: string): string[] {
  const cleaned = text.replace(HARMLESS, " ");
  return [...cleaned.matchAll(SUPERLATIVES)].map((match) => match[0].toLowerCase());
}
