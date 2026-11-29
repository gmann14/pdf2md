/**
 * The fidelity oracle's own reading of text that the PDF.js text layer does not hold.
 *
 * Two cases, both read from what the PDF itself says:
 *
 * 1. PDF.js returns a control code for a glyph it cannot name, although the
 *    font's code-to-glyph-name list names it ("one.tab" at code 25). The code
 *    is replaced by the character the name stands for.
 * 2. A font keeps a printable glyph at a code that PDF.js takes for white space
 *    (tab, line feed, vertical tab, form feed, carriage return). PDF.js writes a
 *    space for it or nothing. The page's drawing operations still list every
 *    glyph of every string, so the glyph is put back from there.
 *
 * This file imports nothing from the converter, and must not: the oracle may
 * not agree with the converter by running the converter's code. A test checks it.
 *
 * Limits. A page is looked at only when its text items hold a control code, so
 * a page whose only unread glyphs sit at white-space codes is not seen. Private-use
 * characters are left as they are: nothing in the PDF says what they draw.
 */

/** Glyph names of the Adobe Glyph List that stand for one plain character. Space is not text. */
const NAMED_CHARACTERS: Readonly<Record<string, string>> = {
  zero: "0", one: "1", two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9",
  period: ".", comma: ",", colon: ":", semicolon: ";", exclam: "!", question: "?",
  hyphen: "-", minus: "−", plus: "+", equal: "=", less: "<", greater: ">", multiply: "×",
  slash: "/", backslash: "\\", bar: "|", asterisk: "*", ampersand: "&", at: "@", numbersign: "#",
  percent: "%", dollar: "$", degree: "°", underscore: "_", asciitilde: "~", asciicircum: "^",
  parenleft: "(", parenright: ")", bracketleft: "[", bracketright: "]", braceleft: "{", braceright: "}",
  quotesingle: "'", quotedbl: '"', quoteleft: "‘", quoteright: "’",
  quotedblleft: "“", quotedblright: "”", endash: "–", emdash: "—", bullet: "•",
};

/**
 * The character a glyph name stands for, or undefined when the name does not
 * say. A suffix after the first dot only picks a variant ("one.tab" is "one").
 * Read: one ASCII letter, the names above, and "uniXXXX" or "uXXXX[XX]".
 */
export function glyphNameChar(name: unknown): string | undefined {
  if (typeof name !== "string") return undefined;
  const base = name.split(".", 1)[0] ?? "";
  if (/^[A-Za-z]$/.test(base)) return base;
  if (Object.hasOwn(NAMED_CHARACTERS, base)) return NAMED_CHARACTERS[base];
  const hex = /^(?:uni([0-9A-F]{4})|u([0-9A-F]{4,6}))$/.exec(base);
  if (!hex) return undefined;
  const point = parseInt(hex[1] ?? hex[2] ?? "", 16);
  // Not a character: surrogates and values past the end of Unicode. Not text: white space and control codes.
  if (point > 0x10ffff || (point >= 0xd800 && point <= 0xdfff)) return undefined;
  const char = String.fromCodePoint(point);
  return char.trim() === "" || CONTROL_CODE.test(char) ? undefined : char;
}

/** Control codes: what PDF.js returns for a glyph it has no Unicode value for. */
export const CONTROL_CODE = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F-\x9F]/;

/** Replace each control code that `names` (a font's code-to-glyph-name list) can read. */
export function decodeControlCodes(text: string, names: readonly unknown[]): string {
  return text.replace(new RegExp(CONTROL_CODE.source, "g"), (code) => glyphNameChar(names[code.charCodeAt(0)]) ?? code);
}

/** A text item of the PDF.js text layer, as far as the oracle reads it. */
export interface LayerItem {
  str: string;
  fontName: string;
  transform: number[];
  width: number;
  height: number;
  hasEOL: boolean;
}

/** What the oracle reads of a font. */
export interface FontFacts {
  /** Glyph name by character code. */
  names: readonly unknown[];
  /** Glyph units to text units: 0.001 for all but some Type 3 fonts. */
  unit: number;
}

/** The numbers PDF.js gives the drawing operations read here. */
export interface DrawingCodes {
  setFont: number;
  showText: number;
  beginAnnotation: number;
  endAnnotation: number;
}

export interface DrawingOperations {
  fnArray: ArrayLike<number>;
  argsArray: ArrayLike<unknown>;
}

/** One thing a string-drawing operation draws. `op` numbers the operation: one string of the page. */
type Drawn =
  /** A glyph the text layer holds, as the text it has there. */
  | { kind: "seen"; op: number; text: string }
  /** A printable glyph the text layer does not hold. `advance` is its width in font sizes. */
  | { kind: "hidden"; op: number; char: string; advance: number }
  /** A word break inside the string: a space glyph, or a shift to the right of a quarter of the font size or more. */
  | { kind: "space"; op: number };

/** A shift along the line that separates two words, in thousandths of the font size. Negative moves right. */
const WORD_GAP = -250;

/** Text as it is compared between the text layer and the drawn glyphs: NFKC, no white space, no format marks. */
function comparable(text: string): string {
  return text.normalize("NFKC").replace(/[\s\p{Cf}]+/gu, "");
}

/** Everything the page's strings draw, in drawing order. Annotations are left out: the text layer has none. */
function drawnOnPage(ops: DrawingOperations, codes: DrawingCodes, fontOf: (id: string) => FontFacts | undefined): Drawn[] {
  const drawn: Drawn[] = [];
  let font: FontFacts | undefined;
  let annotations = 0;
  for (let op = 0; op < ops.fnArray.length; op++) {
    const fn = ops.fnArray[op];
    const args: unknown = ops.argsArray[op];
    if (fn === codes.beginAnnotation) annotations++;
    else if (fn === codes.endAnnotation) annotations = Math.max(0, annotations - 1);
    else if (fn === codes.setFont) {
      const id: unknown = Array.isArray(args) ? args[0] : undefined;
      font = typeof id === "string" ? fontOf(id) : undefined;
    } else if (fn === codes.showText && annotations === 0 && Array.isArray(args) && Array.isArray(args[0])) {
      for (const entry of args[0] as unknown[]) {
        if (typeof entry === "number") {
          if (entry <= WORD_GAP) drawn.push({ kind: "space", op });
          continue;
        }
        if (typeof entry !== "object" || entry === null) continue;
        const { unicode, originalCharCode, width } = entry as { unicode?: unknown; originalCharCode?: unknown; width?: unknown };
        if (typeof unicode !== "string" || unicode === "") continue;
        if (unicode.trim() !== "") {
          const text = comparable(unicode);
          if (text !== "") drawn.push({ kind: "seen", op, text });
          continue;
        }
        // PDF.js takes this glyph for white space. It is text when its name says so.
        const char = typeof originalCharCode === "number" ? glyphNameChar(font?.names[originalCharCode]) : undefined;
        if (char === undefined) drawn.push({ kind: "space", op });
        else drawn.push({ kind: "hidden", op, char, advance: (typeof width === "number" ? width : 0) * (font?.unit ?? 0.001) });
      }
    }
  }
  return drawn;
}

/** The text of hidden glyphs and word breaks, as the string draws them. */
function spell(drawn: readonly Drawn[]): string {
  let text = "";
  for (const d of drawn) {
    if (d.kind === "hidden") text += d.char;
    else if (d.kind === "space" && !text.endsWith(" ")) text += " ";
  }
  return text;
}

const hasHidden = (drawn: readonly Drawn[]) => drawn.some((d) => d.kind === "hidden");
const advanceOf = (drawn: readonly Drawn[]) => drawn.reduce((sum, d) => sum + (d.kind === "hidden" ? d.advance : 0), 0);

/** A text item being rebuilt: `body` up to its last glyph, `tail` the white space after it. */
interface Rebuilt {
  item: LayerItem;
  body: string;
  tail: string;
}

/** Length of the item's baseline direction: the font size along the line. */
const along = (item: LayerItem) => Math.hypot(item.transform[0] ?? 0, item.transform[1] ?? 0);

/**
 * Make the item wider by hidden glyphs of `advance` font sizes, at its start
 * (moving the start back) or at its end. Returns `blanks` without the blank
 * items that lie where the glyphs are: PDF.js wrote them for the hole the
 * glyphs left.
 */
function grow(item: LayerItem, advance: number, atStart: boolean, blanks: readonly Rebuilt[]): Rebuilt[] {
  const [a = 0, b = 0, , , e = 0, f = 0] = item.transform;
  const size = along(item) || 1;
  const added = size * advance;
  if (atStart) {
    item.transform[4] = e - a * advance;
    item.transform[5] = f - b * advance;
  }
  const from = atStart ? 0 : item.width;
  item.width += added;
  const slack = size * 0.05;
  return blanks.filter(({ item: blank }) => {
    const dx = (blank.transform[4] ?? 0) - (item.transform[4] ?? 0);
    const dy = (blank.transform[5] ?? 0) - (item.transform[5] ?? 0);
    const forward = (dx * a + dy * b) / size;
    const sideways = Math.abs(dy * a - dx * b) / size;
    const inside = sideways < size * 0.5 && forward >= from - slack && forward + blank.width <= from + added + slack;
    return !inside;
  });
}

/**
 * Walk the text items and the drawn glyphs together and put the hidden glyphs
 * into the items. Every glyph of every item must be the next drawn glyph;
 * otherwise nothing can be placed safely and the answer is null.
 *
 * Where a hidden glyph goes follows from the string (the operation) that drew it:
 * - between two glyphs of its string, it replaces whatever the text layer has
 *   between them; if they are in two items, the items become one;
 * - before the first or after the last glyph of its string, it joins that glyph,
 *   and the item grows by the glyph's width, so that a string that touches it
 *   still touches it;
 * - in a string with no other glyph, it stands alone as a word of its own.
 */
function placeHidden(
  items: readonly LayerItem[],
  drawn: readonly Drawn[],
  namesOf: (item: LayerItem) => readonly unknown[],
): LayerItem[] | null {
  const out: Rebuilt[] = [];
  let blanks: Rebuilt[] = [];
  let next = 0;
  /** The item and the string of the last glyph that was matched. */
  let last: { at: Rebuilt; op: number } | undefined;

  const copy = (item: LayerItem): LayerItem => ({ ...item, transform: [...item.transform] });
  /** Hidden glyphs of strings with no other glyph: each string a word of its own, placed by `near`. */
  const standAlone = (drawnAlone: readonly Drawn[], near: LayerItem) => {
    for (const op of new Set(drawnAlone.map((d) => d.op))) {
      const text = spell(drawnAlone.filter((d) => d.op === op)).trim();
      if (text !== "") out.push({ item: { ...copy(near), width: 0, hasEOL: false }, body: ` ${text} `, tail: "" });
    }
  };

  for (const source of items) {
    const str = source.str;
    if (comparable(str) === "") {
      blanks.push({ item: copy(source), body: str, tail: "" });
      continue;
    }
    const names = namesOf(source);
    let current: Rebuilt | undefined;
    let gap = "";
    let i = 0;
    for (;;) {
      while (i < str.length && comparable(str[i] ?? "") === "") gap += str[i++];
      if (i >= str.length) break;

      // The next glyph the text layer holds, and what was drawn before it since the last one.
      const between: Drawn[] = [];
      let glyph: Extract<Drawn, { kind: "seen" }> | undefined;
      while (next < drawn.length && glyph === undefined) {
        const d = drawn[next++];
        if (d?.kind === "seen") glyph = d;
        else if (d) between.push(d);
      }
      if (glyph === undefined) return null;
      let taken = "";
      while (i < str.length && comparable(taken).length < glyph.text.length) taken += str[i++];
      if (comparable(taken) !== glyph.text) return null;

      const op = glyph.op;
      if (last && last.op === op && hasHidden(between)) {
        // One string drew the last glyph, the hidden ones and this one: its own spelling stands.
        if (!current) {
          current = last.at;
          const from = current.item;
          from.width = Math.hypot((source.transform[4] ?? 0) - (from.transform[4] ?? 0), (source.transform[5] ?? 0) - (from.transform[5] ?? 0)) + source.width;
          from.hasEOL = source.hasEOL;
          blanks = [];
        }
        current.body += spell(between);
      } else {
        // Hidden glyphs that end the last string or start this one join their string.
        const lastAt = last?.at;
        const trail = last ? between.filter((d) => d.op === last?.op) : [];
        const lead = between.filter((d) => d.op === op);
        if (lastAt && hasHidden(trail)) {
          lastAt.body += spell(trail).trimEnd();
          if (lastAt !== current) blanks = grow(lastAt.item, advanceOf(trail), false, blanks);
        }
        const starts = current === undefined;
        if (!current) current = { item: copy(source), body: "", tail: "" };
        current.body += gap;
        if (hasHidden(lead)) {
          current.body += spell(lead).trimStart();
          if (starts) blanks = grow(current.item, advanceOf(lead), true, blanks);
        }
        if (starts) {
          out.push(...blanks);
          blanks = [];
        }
        standAlone(between.filter((d) => d.op !== op && d.op !== last?.op), lastAt?.item ?? source);
        if (starts) out.push(current);
      }
      gap = "";
      current.body += decodeControlCodes(taken, names);
      current.tail = "";
      last = { at: current, op };
    }
    if (current) current.tail = gap;
  }

  // What is drawn after the last glyph of the text layer.
  const rest = drawn.slice(next);
  if (rest.some((d) => d.kind === "seen")) return null;
  const trail = rest.filter((d) => d.op === last?.op);
  if (last && hasHidden(trail)) {
    last.at.body += spell(trail).trimEnd();
    blanks = grow(last.at.item, advanceOf(trail), false, blanks);
  }
  out.push(...blanks);
  const lastItem = last?.at.item ?? items[items.length - 1];
  if (lastItem) standAlone(rest.filter((d) => d.op !== last?.op), lastItem);
  return out.map(({ item, body, tail }) => ({ ...item, str: body + tail }));
}

/**
 * The page's text items with the unread glyphs read: control codes by glyph
 * name, and hidden glyphs from the drawing operations. When the items are not
 * exactly the drawn glyphs in order, only the control codes are read.
 */
export function readGlyphText(
  items: readonly LayerItem[],
  ops: DrawingOperations,
  codes: DrawingCodes,
  fontOf: (id: string) => FontFacts | undefined,
): LayerItem[] {
  const fonts = new Map<string, FontFacts | undefined>();
  const cached = (id: string) => {
    if (!fonts.has(id)) fonts.set(id, fontOf(id));
    return fonts.get(id);
  };
  const namesOf = (item: LayerItem) => cached(item.fontName)?.names ?? [];
  const drawn = drawnOnPage(ops, codes, cached);
  const placed = hasHidden(drawn) ? placeHidden(items, drawn, namesOf) : null;
  return placed ?? items.map((item) => ({ ...item, str: decodeControlCodes(item.str, namesOf(item)) }));
}
