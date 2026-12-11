import { describe, expect, it } from "vitest";
import { drawnGlyphs, placeHiddenGlyphs, type DrawnGlyph } from "./hidden-glyphs.js";

/** Glyphs of one drawing operation. "3?" is a hidden 3; " " is a word break. */
function run(op: number, spec: string): DrawnGlyph[] {
  const glyphs: DrawnGlyph[] = [];
  let breakBefore = false;
  for (let i = 0; i < spec.length; i++) {
    if (spec[i] === " ") {
      if (glyphs.length > 0) glyphs[glyphs.length - 1].breakAfter = true;
      breakBefore = true;
      continue;
    }
    const hidden = spec[i + 1] === "?";
    glyphs.push({ text: hidden ? "" : spec[i], hidden: hidden ? spec[i] : undefined, op, breakBefore, breakAfter: false, fontName: "F" });
    if (hidden) i++;
    breakBefore = false;
  }
  return glyphs;
}

const patched = (strs: string[], glyphs: DrawnGlyph[]) => {
  const items = strs.map((str) => ({ str }));
  const result = placeHiddenGlyphs(items, glyphs);
  return result && { strs: items.map((item) => result.patches.get(item)?.str ?? item.str), placed: result.placed.size, patches: items.map((item) => result.patches.get(item)) };
};

describe("placeHiddenGlyphs (TX-2)", () => {
  it("replaces the space PDF.js left where a glyph was", () => {
    expect(patched(["2 .6"], run(1, "23?.6"))?.strs).toEqual(["23.6"]);
    expect(patched(["0. 0"], run(1, "0.5?0"))?.strs).toEqual(["0.50"]);
  });

  it("inserts where PDF.js left no space", () => {
    expect(patched(["2.6"], run(1, "23?.6"))?.strs).toEqual(["23.6"]);
  });

  it("keeps a real space next to the glyph", () => {
    expect(patched(["to .99"], run(1, "to 3?.99"))?.strs).toEqual(["to 3.99"]);
    expect(patched(["2 apples"], run(1, "23? apples"))?.strs).toEqual(["23 apples"]);
  });

  it("gives a glyph at the end of a string to the item before it", () => {
    const result = patched(["–0.", "Total"], [...run(1, "–0.3?"), ...run(2, "Total")]);
    expect(result?.strs).toEqual(["–0.3", "Total"]);
    expect(result?.patches[0]?.trail).toBe(1);
  });

  it("gives a glyph after a word break to the item after it (a table row drawn as one string)", () => {
    const result = patched(["10.2", " ", ".7"], run(1, "10.2 9?.7"));
    expect(result?.strs).toEqual(["10.2", " ", "9.7"]);
    expect(result?.patches[2]?.lead).toBe(1);
  });

  it("joins two items that one string drew around the glyph, and drops the blank item between them", () => {
    const result = patched(["1", " ", ".8"], run(1, "15?.8"));
    expect(result?.strs).toEqual(["15", "", ".8"]);
    expect(result?.patches[0]?.touchesNext).toBe(true);
  });

  it("gives a glyph that ends its string after a space to the item before it", () => {
    expect(patched(["Table", "Next"], [...run(1, "Table 3?"), ...run(2, "Next")])?.strs).toEqual(["Table 3", "Next"]);
    expect(patched(["Table", "Next"], [...run(1, "Table 3?3?"), ...run(2, "Next")])?.strs).toEqual(["Table 33", "Next"]);
  });

  it("puts back a glyph after the last item", () => {
    expect(patched(["1."], run(1, "1.3?"))?.strs).toEqual(["1.3"]);
  });

  it("leaves a glyph drawn on its own unplaced", () => {
    const result = patched(["11", "22"], [...run(1, "11"), ...run(2, "3?"), ...run(3, "22")]);
    expect(result?.strs).toEqual(["11", "22"]);
    expect(result?.placed).toBe(0);
  });

  it("changes nothing when the items are not the drawn glyphs in order", () => {
    expect(patched(["ab", "cd"], [...run(1, "cd3?"), ...run(2, "ab")])).toBeNull();
    expect(patched(["abc"], run(1, "ab"))).toBeNull();
  });

  it("matches ligatures and ignores white space in the items", () => {
    const glyphs = run(1, "o3?ce");
    glyphs.splice(1, 0, { text: "ffi", op: 1, breakBefore: false, breakAfter: false, fontName: "F" });
    // Glyphs: o, ffi, hidden 3, c, e. The text layer spells the ligature out.
    expect(patched(["offi ce"], glyphs)?.strs).toEqual(["offi3ce"]);
  });
});

describe("drawnGlyphs (TX-2)", () => {
  const codes = { setFont: 1, showText: 2, beginAnnotation: 3, endAnnotation: 4 };
  const differences: unknown[] = [];
  differences[13] = "three.tab";
  differences[10] = "space";
  const fontOf = (id: string) => (id === "f1" ? { name: "Demo", differences } : undefined);
  const glyph = (unicode: string, originalCharCode: number) => ({ unicode, originalCharCode });

  it("marks a printable glyph at a white-space code as hidden, and notes word breaks", () => {
    const ops = {
      fnArray: [1, 2],
      argsArray: [["f1", 12], [[glyph("1", 49), glyph("\r", 13), glyph(" ", 32), glyph("\n", 10), -500, glyph("ﬁ", 174)]]],
    };
    expect(drawnGlyphs(ops, codes, fontOf)).toEqual([
      { text: "1", hidden: undefined, op: 1, breakBefore: false, breakAfter: false, fontName: "Demo" },
      { text: "", hidden: "3", op: 1, breakBefore: false, breakAfter: true, fontName: "Demo" },
      { text: "fi", hidden: undefined, op: 1, breakBefore: true, breakAfter: false, fontName: "Demo" },
    ]);
  });

  it("skips annotations, unknown fonts and odd arguments", () => {
    const ops = {
      fnArray: [1, 3, 2, 4, 1, 2, 2],
      argsArray: [["f1", 12], [], [[glyph("\r", 13)]], [], ["f2", 12], [[glyph("\r", 13), null, "x"]], null],
    };
    expect(drawnGlyphs(ops, codes, fontOf)).toEqual([]);
  });
});
