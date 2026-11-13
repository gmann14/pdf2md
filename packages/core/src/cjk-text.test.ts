// @vitest-environment node

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { convert } from "./converter.js";
import { makeRawPdf } from "./testing/make-pdf.js";

const corpus = resolve(dirname(fileURLToPath(import.meta.url)), "../../../test-corpus/real-pdfs");
const pdfOf = (name: string) => new Uint8Array(readFileSync(resolve(corpus, name)));

const stream = (data: string) => `<< /Length ${data.length} >>\nstream\n${data}\nendstream`;

/**
 * `makePdf` writes Latin-1 only, so it cannot draw Chinese. Instead the font is
 * Helvetica plus a /ToUnicode map (the table inside a PDF font that says which
 * Unicode text each character code stands for). Every distinct non-ASCII
 * character of the text gets one code from 0xA1 upward. The glyphs on screen
 * would be wrong; the extracted text is what the test needs.
 */
function codedFont(text: string) {
  const chars = [...new Set([...text].filter((c) => c.charCodeAt(0) > 0x7f))];
  const codeOf = new Map(chars.map((c, i) => [c, 0xa1 + i]));
  if (0xa1 + chars.length > 0xff) throw new Error("too many distinct characters for one font");
  const pairs = chars.map((c) => `<${codeOf.get(c)!.toString(16)}> <${c.codePointAt(0)!.toString(16).padStart(4, "0")}>`);
  const cmap = [
    "/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap",
    "/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def",
    "1 begincodespacerange\n<00> <FF>\nendcodespacerange",
    `${pairs.length} beginbfchar\n${pairs.join("\n")}\nendbfchar`,
    "endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend",
  ].join("\n");
  const encode = (s: string) =>
    [...s]
      .map((c) => {
        const code = codeOf.get(c);
        if (code !== undefined) return `\\${code.toString(8)}`;
        return /[\\()]/.test(c) ? `\\${c}` : c;
      })
      .join("");
  return { toUnicode: stream(cmap), encode };
}

interface CjkLine {
  text: string;
  y: number;
  /** "gaps": one item per character, 15 pt apart (12 pt wide). "run": one string, with the text's own spaces. */
  mode: "gaps" | "run";
}

/** Pages of CJK lines. Objects: 1 catalog, 2 page tree, 3 font, 4 /ToUnicode, then a page and its content per page. */
function cjkPdf(pages: CjkLine[][]): Uint8Array {
  const font = codedFont(pages.flat().map((l) => l.text).join(""));
  const pageIds = pages.map((_, i) => 5 + i * 2);
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pages.length} >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding /ToUnicode 4 0 R >>",
    font.toUnicode,
  ];
  for (const lines of pages) {
    const content = lines
      .map(({ text, y, mode }) =>
        mode === "run"
          ? `BT /F1 12 Tf 1 0 0 1 72 ${y} Tm (${font.encode(text)}) Tj ET`
          : [...text].map((ch, i) => `BT /F1 12 Tf 1 0 0 1 ${72 + i * 15} ${y} Tm (${font.encode(ch)}) Tj ET`).join("\n"),
      )
      .join("\n");
    const id = objects.length + 1;
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${id + 1} 0 R >>`);
    objects.push(stream(content));
  }
  return makeRawPdf(objects);
}

const LINE_1 = "鉴于对人类家庭所有成员的固有尊严";
const LINE_2 = "及其平等的和不移的权利的承认乃是";
const squash = (s: string) => s.replace(/\s+/g, "");

describe("Chinese text keeps its characters and drops the spaces that are not there (TX-10)", () => {
  // Step 2 of TX-10 (closeCjkSpaces, separatorBetween) waits for TX-6, which changes separatorBetween.
  it.skip("joins single characters placed 3 pt apart, across a wrapped line", async () => {
    const pdf = cjkPdf([[{ text: LINE_1, y: 700, mode: "gaps" }, { text: LINE_2, y: 686, mode: "gaps" }]]);
    const { markdown } = await convert(pdf);
    expect(markdown).toBe(LINE_1 + LINE_2);
  });

  // Step 2 of TX-10 (closeCjkSpaces, separatorBetween) waits for TX-6, which changes separatorBetween.
  it.skip("removes the space glyphs that a justified line has between characters", async () => {
    // One string with a real space after every character, as multilingual-udhr-chinese.pdf has.
    const spaced = [...LINE_1].join(" ");
    const { markdown } = await convert(cjkPdf([[{ text: spaced, y: 700, mode: "run" }]]));
    expect(markdown).toBe(LINE_1);
  });

  it("keeps the spaces next to Latin text and digits", async () => {
    const { markdown } = await convert(cjkPdf([[{ text: "Windows 11 用户指南 for all", y: 700, mode: "run" }]]));
    expect(markdown).toBe("Windows 11 用户指南 for all");
  });

  it("keeps the spaces between Korean words", async () => {
    const { markdown } = await convert(cjkPdf([[{ text: "대한민국 헌법 제1조", y: 700, mode: "run" }]]));
    expect(markdown).toBe("대한민국 헌법 제1조");
  });

  it("does not lose characters that repeat in the first line of several pages", async () => {
    // Six pages. The first line of each page is single characters (as in the UN text) taken from the
    // same twelve, in a different order. Body lines fill the rest of the page.
    const pool = [..."人的权有和以自由生而在尊"];
    const rotate = (n: number) => pool.slice(n).concat(pool.slice(0, n)).join("");
    const body = ["alpha bravo charlie stay here", "delta echo foxtrot stay here", "golf hotel india stay here", "juliet kilo lima stay here"];
    const pages: CjkLine[][] = Array.from({ length: 6 }, (_, p) => [
      { text: rotate(p * 2), y: 740, mode: "gaps" as const },
      ...Array.from({ length: 24 }, (_, k) => ({ text: body[(k + p) % 4] + " " + "xyz".repeat(1 + ((k + p) % 3)), y: 700 - k * 20, mode: "run" as const })),
    ]);
    const { markdown } = await convert(cjkPdf(pages));
    for (let p = 0; p < 6; p++) expect(squash(markdown)).toContain(rotate(p * 2));
  });
});

describe("Chinese text in a real file (multilingual-udhr-chinese.pdf)", () => {
  it("keeps every character of Article 1 (the first line of page 2)", async () => {
    const { markdown } = await convert(pdfOf("multilingual-udhr-chinese.pdf"), { pages: "2" });
    expect(squash(markdown)).toContain("人人生而自由");
    expect(squash(markdown)).toContain("在尊严和权利上一律平等");
  });

  it("has as many Han characters as the PDF text layer (2,675 in 7 pages)", async () => {
    const { markdown } = await convert(pdfOf("multilingual-udhr-chinese.pdf"));
    expect((markdown.match(/\p{Script=Han}/gu) ?? []).length).toBe(2675);
  });

  // Step 2 of TX-10 (closeCjkSpaces, separatorBetween) waits for TX-6, which changes separatorBetween.
  it.skip("writes page 1 without spaces between Han characters", async () => {
    const { markdown } = await convert(pdfOf("multilingual-udhr-chinese.pdf"), { pages: "1" });
    expect(markdown).not.toMatch(/\p{Script=Han} \p{Script=Han}/u);
  });
});

describe("Kangxi and radical code points become ordinary Han characters (TX-10)", () => {
  it("normalises the Kangxi block and the one radical the audit names", async () => {
    // U+2F0A (Kangxi enter), U+2ED4 (simplified gate radical), then plain 指南.
    const { markdown } = await convert(cjkPdf([[{ text: "\u2F0A\u2ED4指南", y: 700, mode: "run" }]]));
    expect(markdown).toBe("入门指南");
  });

  it("fixes the headings of manual-arduino-guide.pdf (pages 3 and 4)", async () => {
    const page3 = await convert(pdfOf("manual-arduino-guide.pdf"), { pages: "3" });
    expect(page3.markdown).toContain("11.1 应用示例");
    const page4 = await convert(pdfOf("manual-arduino-guide.pdf"), { pages: "4" });
    expect(page4.markdown).toContain("入门指南");
    expect(page4.markdown).not.toMatch(/[\u2E80-\u2FDF]/);
  });
});
