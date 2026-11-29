/**
 * Glyphs that never reach the text layer (TX-2).
 *
 * Some fonts keep a printable glyph at a code that PDF.js reads as white space:
 * tab, line feed, vertical tab, form feed or carriage return ("three.tab" at
 * code 13). PDF.js turns such a glyph into a space or drops it, so the text
 * layer cannot show where it was. The page's drawing operations still hold
 * every glyph in order. This module matches the text items to those glyphs and
 * puts the hidden ones back; when the two do not match exactly it changes
 * nothing, and the caller reports the glyphs as missing.
 */
import { glyphNameToText } from "./detection.js";

/** One glyph a page draws, in drawing order. */
export interface DrawnGlyph {
  /** Its text as the text layer holds it (NFKC, no white space). Empty for a hidden glyph. */
  text: string;
  /** For a hidden glyph: what it is ("3"). */
  hidden?: string;
  /** Index of the text-drawing operation it belongs to: one string of the page. */
  op: number;
  /** A word break comes right before it in the same operation: a real space glyph or a wide shift. */
  breakBefore: boolean;
  /** A word break comes right after it in the same operation. */
  breakAfter: boolean;
  /** Real name of its font; empty when unknown. */
  fontName: string;
}

/** A font as far as glyph recovery needs it. */
export interface GlyphFont {
  name: string;
  /** The font's code-to-glyph-name list. */
  differences: readonly unknown[];
}

/** The numbers PDF.js gives the operations this module reads. */
export interface GlyphOpCodes {
  setFont: number;
  showText: number;
  beginAnnotation: number;
  endAnnotation: number;
}

/** A shift along the line, in thousandths of the font size, from which two glyphs are apart (a table row drawn as one string). */
const WIDE_SHIFT = 300;

/** The text of a string as the glyph list spells it: NFKC, no white space. */
function layerText(s: string): string {
  return s.normalize("NFKC").replace(/\s+/g, "");
}

/**
 * List the glyphs of a page's text-drawing operations, in order. Annotations
 * are skipped: their text is not in the text layer. A glyph is hidden when its
 * Unicode value is white space and the font's glyph name is printable.
 */
export function drawnGlyphs(
  ops: { fnArray: ArrayLike<number>; argsArray: ArrayLike<unknown> },
  codes: GlyphOpCodes,
  fontOf: (id: string) => GlyphFont | undefined,
): DrawnGlyph[] {
  const glyphs: DrawnGlyph[] = [];
  const fonts = new Map<string, GlyphFont | undefined>();
  let font: GlyphFont | undefined;
  let annotationDepth = 0;
  for (let op = 0; op < ops.fnArray.length; op++) {
    const fn = ops.fnArray[op];
    const args: unknown = ops.argsArray[op];
    if (fn === codes.beginAnnotation) annotationDepth++;
    else if (fn === codes.endAnnotation) annotationDepth = Math.max(0, annotationDepth - 1);
    if (!Array.isArray(args)) continue;
    if (fn === codes.setFont) {
      const id: unknown = args[0];
      if (typeof id !== "string") font = undefined;
      else {
        if (!fonts.has(id)) fonts.set(id, fontOf(id));
        font = fonts.get(id);
      }
    } else if (fn === codes.showText && annotationDepth === 0 && Array.isArray(args[0])) {
      let breakBefore = false;
      let last: DrawnGlyph | undefined;
      const wordBreak = () => {
        if (last) last.breakAfter = true;
        breakBefore = true;
      };
      for (const glyph of args[0] as unknown[]) {
        if (typeof glyph === "number") {
          if (Math.abs(glyph) >= WIDE_SHIFT) wordBreak(); // a shift along the line
          continue;
        }
        if (typeof glyph !== "object" || glyph === null) continue;
        const { unicode, originalCharCode } = glyph as { unicode?: unknown; originalCharCode?: unknown };
        if (typeof unicode !== "string" || /^\p{Cf}+$/u.test(unicode)) continue; // PDF.js skips format marks too
        let hidden: string | undefined;
        if (/^\s*$/.test(unicode)) {
          const name = typeof originalCharCode === "number" ? font?.differences[originalCharCode] : undefined;
          const text = typeof name === "string" ? glyphNameToText(name) : undefined;
          if (text === undefined || text.trim() === "") {
            wordBreak(); // a real space
            continue;
          }
          hidden = text;
        }
        last = {
          text: hidden === undefined ? layerText(unicode) : "",
          hidden,
          op,
          breakBefore,
          breakAfter: false,
          fontName: font?.name ?? "",
        };
        glyphs.push(last);
        breakBefore = false;
      }
    }
  }
  return glyphs;
}

/** A text item's string with its hidden glyphs put back. */
export interface HiddenPatch {
  str: string;
  /** Characters added before the item's first character. */
  lead: number;
  /** Characters added after its last character. */
  trail: number;
  /** The next item with text follows this one with nothing between: the same string drew both. */
  touchesNext?: boolean;
}

/** Put hidden glyphs into `str` at offsets counted in its non-white-space characters. */
function insertHidden(str: string, inserts: { at: number; glyph: DrawnGlyph }[]): HiddenPatch {
  // Index in `str` of each non-white-space character.
  const index: number[] = [];
  for (let i = 0; i < str.length; i++) if (!/\s/.test(str[i])) index.push(i);
  let out = str;
  let lead = 0;
  // From the end, so earlier indexes stay valid. Glyphs at one place go in together.
  for (let i = inserts.length - 1; i >= 0; ) {
    let j = i;
    while (j > 0 && inserts[j - 1].at === inserts[i].at) j--;
    const group = inserts.slice(j, i + 1).map((entry) => entry.glyph);
    const at = inserts[i].at;
    const text = group.map((glyph) => glyph.hidden ?? "").join("");
    const from = at === 0 ? 0 : index[at - 1] + 1;
    const to = index[at];
    const gap = out.slice(from, to); // the space PDF.js left where the glyphs were, if any
    const before = group[0].breakBefore ? gap : "";
    const after = group[group.length - 1].breakAfter ? gap || (at === 0 ? " " : "") : "";
    out = out.slice(0, from) + before + text + after + out.slice(to);
    if (at === 0) lead += group.length;
    i = j - 1;
  }
  return { str: out, lead, trail: 0 };
}

/**
 * Match text items to the drawn glyphs and put the hidden glyphs back into the
 * items' strings. Returns null when some item's characters are not exactly the
 * next glyphs (reordered text, glyphs PDF.js skipped): nothing can then be
 * placed safely. A hidden glyph drawn in an operation of its own belongs to no
 * item and stays unplaced.
 */
export function placeHiddenGlyphs<T extends { str: string }>(
  items: readonly T[],
  glyphs: readonly DrawnGlyph[],
): { patches: Map<T, HiddenPatch>; placed: Set<DrawnGlyph> } | null {
  const patches = new Map<T, HiddenPatch>();
  const placed = new Set<DrawnGlyph>();
  const append = (item: T, glyph: DrawnGlyph) => {
    const patch = patches.get(item) ?? { str: item.str, lead: 0, trail: 0 };
    patch.str += (glyph.breakBefore ? " " : "") + (glyph.hidden ?? "");
    patch.trail++;
    patches.set(item, patch);
    placed.add(glyph);
  };

  let next = 0;
  let previous: { item: T; op: number } | undefined;
  // White-space-only items since the previous item with text.
  let blanks: T[] = [];
  for (const item of items) {
    const target = layerText(item.str);
    if (target === "") {
      blanks.push(item);
      continue;
    }
    const inserts: { at: number; glyph: DrawnGlyph }[] = [];
    let leading: DrawnGlyph[] = [];
    // Hidden glyphs given to the previous item at this boundary.
    const trailing: DrawnGlyph[] = [];
    let seen = "";
    let op = -1;
    while (seen.length < target.length) {
      const glyph = glyphs[next++];
      if (!glyph) return null;
      if (glyph.hidden !== undefined) {
        if (seen !== "") {
          inserts.push({ at: seen.length, glyph });
          continue;
        }
        // Between two items: take the run of hidden glyphs one operation drew, and give it to one side.
        const group = [glyph];
        while (glyphs[next]?.hidden !== undefined && glyphs[next].op === glyph.op) group.push(glyphs[next++]);
        // After a word break and right before the next glyph, the run starts the next item ("10.2", a gap, then "9.7").
        const startsNext = glyph.breakBefore && !group[group.length - 1].breakAfter && glyphs[next]?.op === glyph.op;
        if (previous && glyph.op === previous.op && leading.length === 0 && !startsNext) {
          for (const hiddenGlyph of group) append(previous.item, hiddenGlyph);
          trailing.push(...group);
        } else leading.push(...group);
        continue;
      }
      if (seen === "") {
        // Hidden glyphs before the first character belong here only if the same operation drew them.
        for (const hiddenGlyph of leading) if (hiddenGlyph.op === glyph.op) inserts.push({ at: 0, glyph: hiddenGlyph });
        leading = [];
        const patch = previous && patches.get(previous.item);
        const lastTrailing = trailing[trailing.length - 1];
        if (previous && patch && lastTrailing && !lastTrailing.breakAfter && glyph.op === previous.op && inserts.length === 0) {
          // One string drew the previous item, the hidden glyphs and this item with no break between.
          // The blank items between them stand for the hidden glyphs, so they go.
          for (const blank of blanks) patches.set(blank, { str: "", lead: 0, trail: 0 });
          patch.touchesNext = true;
        }
      }
      seen += glyph.text;
      op = glyph.op;
    }
    if (seen !== target) return null;
    previous = { item, op };
    blanks = [];
    // Offsets are counted in the item's own characters, so its string must already be in NFKC form.
    if (inserts.length > 0 && item.str.normalize("NFKC") === item.str) {
      const patch = insertHidden(item.str, inserts);
      patches.set(item, patch);
      for (const { glyph } of inserts) placed.add(glyph);
    }
  }
  // Hidden glyphs that end the last item.
  while (previous && glyphs[next]?.hidden !== undefined && glyphs[next].op === previous.op) {
    append(previous.item, glyphs[next++]);
  }
  return { patches, placed };
}
