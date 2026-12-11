// @vitest-environment node
import { describe, expect, it } from "vitest";
import { convert } from "./converter.js";
import { isCodeBlock } from "./detection.js";
import { bestRatio, scalingRatio } from "./testing/scaling.js";
import { makePdf, type TestPdfLine } from "./testing/make-pdf.js";

const T = "Times-Roman";
const C = "Courier";
const body = (y: number): TestPdfLine[] => [
  { text: "The function below returns one when its argument is true and zero otherwise.", x: 72, y, size: 11, font: T },
  { text: "It is short, but the indentation carries the meaning of the whole program.", x: 72, y: y - 14, size: 11, font: T },
];
const mono = (text: string, x: number, y: number, font = C): TestPdfLine => ({ text, x, y, size: 10, font });
const md = async (lines: TestPdfLine[]) => (await convert(makePdf({ pages: [lines] }))).markdown;

describe("a monospace font is evidence of code (LC-4)", () => {
  it("fences a run of command lines", async () => {
    const out = await md([
      ...body(700),
      mono("npm install", 90, 650),
      mono("npm run build", 90, 638),
      mono("npm test", 90, 626),
    ]);
    expect(out).toContain("```\nnpm install\nnpm run build\nnpm test\n```");
  });

  it("fences a two-line function", async () => {
    const out = await md([...body(700), mono("def add(a, b):", 90, 650), mono("return a + b", 114, 638)]);
    // \s* so that this test does not depend on LC-1 (indentation).
    expect(out).toMatch(/```\ndef add\(a, b\):\n\s*return a \+ b\n```/);
  });

  it("does not fence sentences set in a monospace font (already correct)", async () => {
    const out = await md([
      ...body(700),
      mono("This note was typed on an old machine and then scanned.", 72, 650),
      mono("It is plain prose, so it must stay a normal paragraph.", 72, 638),
    ]);
    expect(out).not.toContain("```");
    expect(out).toContain("This note was typed on an old machine");
  });

  it("does not fence anything when the whole document is monospace (already correct)", async () => {
    const out = await md([
      mono("MINUTES OF THE MEETING", 72, 700),
      mono("Present: the chair and four members", 72, 676),
      mono("Apologies: none were received", 72, 664),
      mono("Item 1: scaffolding", 72, 640),
      mono("Item 2: drainage", 72, 628),
    ]);
    expect(out).not.toContain("```");
  });

  it("does not fence a second monospace font in a monospace document (already correct)", async () => {
    const out = await md([
      mono("The report below was printed from a terminal in a fixed-pitch font.", 72, 700),
      mono("Every line of it is in the same typeface, as terminal output is.", 72, 688),
      mono("Only the two short lines after this paragraph are set in oblique.", 72, 676),
      mono("see the notes at the end", 72, 646, "Courier-Oblique"),
      mono("for the method we used", 72, 634, "Courier-Oblique"),
    ]);
    expect(out).not.toContain("```");
  });

  it("does not fence a footnote that holds two web addresses and the word 'and'", async () => {
    const out = await md([
      ...body(700),
      mono("1http://image-net.org/challenges/LSVRC/2015/ and", 90, 650),
      mono("http://mscoco.org/dataset/#detections-challenge2015.", 90, 638),
    ]);
    expect(out).not.toContain("```");
    expect(out).toContain("image-net.org");
  });

  it("fences a shell prompt on one line", async () => {
    const out = await md([...body(700), mono("$ npm install --save left-pad", 90, 650)]);
    expect(out).toContain("```\n$ npm install --save left-pad\n```");
  });
});

describe("the web address check stays linear", () => {
  const item = (str: string) => ({ str, x: 72, y: 100, width: str.length * 6, height: 12, fontSize: 12, fontName: "Helvetica", hasEOL: false, page: 1 });

  // The pattern for "a token that holds a web address" began with an open run
  // of non-space characters, so a long token after a URL was rescanned from
  // every position in it.
  it("takes linear time on a web address followed by one very long token", () => {
    const work = (n: number) => void isCodeBlock([item(`see http://a.org ${"x".repeat(n)}`)]);
    expect(bestRatio(() => scalingRatio(work, 4_000, 3))).toBeLessThan(8);
  });

  it("still reads lines of web addresses and joining words as text, not code", () => {
    const lines = [item("1http://image-net.org/challenges/LSVRC/2015/ and"), { ...item("WWW.example.org/a (see http://b.org)."), y: 114 }];
    expect(isCodeBlock(lines.map((line) => ({ ...line, fontName: "Courier", monospace: true })))).toBe(false);
  });
});
