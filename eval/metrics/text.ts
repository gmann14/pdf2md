/**
 * Reading-order metrics (EV-11). Pure functions, no I/O.
 * NID is a similarity from the longest common subsequence (LCS).
 */

export function normalizeText(text: string): string {
  return text.normalize("NFKC").replace(/\s+/g, " ").trim();
}

/** Length of the longest common subsequence of two lists. Quadratic in time, linear in memory. */
export function lcsLength<T>(a: readonly T[], b: readonly T[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  const [long, short] = a.length >= b.length ? [a, b] : [b, a];
  let prev = new Uint32Array(short.length + 1);
  let curr = new Uint32Array(short.length + 1);
  for (let i = 1; i <= long.length; i++) {
    for (let j = 1; j <= short.length; j++) {
      curr[j] = long[i - 1] === short[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], curr[j - 1]);
    }
    [prev, curr] = [curr, prev];
  }
  return prev[short.length];
}

/**
 * Normalised indel distance as a similarity: 2 x LCS / (reference + output).
 * 1 for identical text; falls when text is moved, lost or added.
 */
export function nid(reference: string, output: string, unit: "char" | "word" = "char"): number {
  const split = (s: string): string[] =>
    unit === "char" ? Array.from(normalizeText(s)) : normalizeText(s).toLowerCase().split(" ").filter(Boolean);
  const a = split(reference);
  const b = split(output);
  if (a.length + b.length === 0) return 1;
  return (2 * lcsLength(a, b)) / (a.length + b.length);
}

/** Kendall's tau of a list of positions: (right-order pairs - wrong-order pairs) / all pairs. */
export function kendallTau(positions: readonly number[]): number {
  const n = positions.length;
  if (n < 2) return 1;
  let concordant = 0;
  let discordant = 0;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (positions[i] < positions[j]) concordant++;
      else if (positions[i] > positions[j]) discordant++;
    }
  }
  return (concordant - discordant) / ((n * (n - 1)) / 2);
}

/**
 * Find each reference block in the output (first 40 normalised characters) and score the order.
 * `found` says how many blocks were located: a block that is not found says nothing about order.
 */
export function blockKendallTau(
  referenceBlocks: readonly string[],
  output: string,
): { tau: number; found: number; total: number } {
  const haystack = normalizeText(output).toLowerCase();
  const positions: number[] = [];
  // A block that repeats is looked for after the place where its last copy was found.
  // Without this every copy lands on the first place and a document in the right order scores below 1.
  const searchFrom = new Map<string, number>();
  for (const block of referenceBlocks) {
    const needle = normalizeText(block).toLowerCase().slice(0, 40);
    const at = needle.length === 0 ? -1 : haystack.indexOf(needle, searchFrom.get(needle) ?? 0);
    if (at < 0) continue;
    positions.push(at);
    searchFrom.set(needle, at + needle.length);
  }
  return { tau: kendallTau(positions), found: positions.length, total: referenceBlocks.length };
}

/**
 * Mean word-level NID over the pages of one document. Each page is a list of
 * word tokens. Pages with fewer than `minWords` reference words are skipped:
 * a title page with six words gives a noisy score.
 */
export function meanPageNid(
  referencePages: readonly (readonly string[])[],
  outputPages: readonly (readonly string[])[],
  minWords = 20,
): { mean: number; min: number; scored: number } {
  let sum = 0;
  let min = 1;
  let scored = 0;
  referencePages.forEach((reference, i) => {
    if (reference.length < minWords) return;
    const output = outputPages[i] ?? [];
    const score = (2 * lcsLength(reference, output)) / (reference.length + output.length);
    sum += score;
    min = Math.min(min, score);
    scored++;
  });
  return scored === 0 ? { mean: 1, min: 1, scored: 0 } : { mean: sum / scored, min, scored };
}
