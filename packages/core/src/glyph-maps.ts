/**
 * Fixes for fonts whose characters PDF.js cannot read. Each rule names a font
 * and says which character PDF.js returns for a glyph, and what the glyph
 * really draws. Add an entry only when a tracked PDF page shows it.
 */
export interface GlyphMap {
  /** Matches the font name without the "ABCDEF+" subset prefix. */
  font: RegExp;
  /** One character as PDF.js returned it -> the text it stands for ("" drops it). */
  map: Readonly<Record<string, string>>;
}

export const GLYPH_MAPS: readonly GlyphMap[] = [
  // TeX math italic: slot 15 is epsilon (checked: scientific-rl-survey.pdf p10, academic-attention-paper.pdf p7).
  // Slot 96 is the script l, which PDF.js returns as a backtick (slides-stanford-ml.pdf p2).
  { font: /^CMMI\d+$/, map: { "\u000f": "\u03B5", "`": "\u2113" } },
  // Wingdings: values from the audit's files (not tracked); U+25AA already maps in cleanText.
  { font: /^Wingdings/, map: { "\uF0FC": "\u2713", "\uF046": "\u261E", "\uF06E": "\u25A0" } },
  // OpenSymbol: read from the formula on whitepaper-bitcoin.pdf page 7.
  { font: /^OpenSymbol$/, map: { "\uE09E": "(", "\uE09F": ")", "\uE085": ">", "\uE0C1": "\u03BB" } },
];

/** Replace the characters of `text` that a rule for `fontName` knows. */
export function remapGlyphs(fontName: string, text: string): string {
  const rules = GLYPH_MAPS.filter((r) => r.font.test(fontName));
  if (rules.length === 0) return text;
  return [...text].map((c) => rules.find((r) => c in r.map)?.map[c] ?? c).join("");
}
