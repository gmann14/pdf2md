// @vitest-environment node

import { describe, expect, it } from "vitest";
import { convert } from "./converter.js";
import { makePdf, type TestPdfLine } from "./testing/make-pdf.js";
import { scalingRatioAsync } from "./testing/scaling.js";

/** A body page of a book chapter, with an optional running header. PDF y is bottom-up. */
function bookPage(n: number, header: boolean): TestPdfLine[] {
  return [
    ...(header ? [{ text: "Vector Calculus", x: 72, y: 750, size: 9 }] : []),
    { text: `Section ${n} works through one more example in full.`, x: 72, y: 690, size: 11 },
    { text: `The second line of page ${n} keeps this a paragraph of text.`, x: 72, y: 675, size: 11 },
    { text: String(n), x: 302, y: 40, size: 9 },
  ];
}

describe("running headers", () => {
  it("strips a header on even pages only and keeps the chapter title that shares its text", async () => {
    // Pages 2, 4 and 6 carry the header at one height; page 1 has the chapter
    // title, with the same text, lower down. That is 4 of 8 pages, but only 3
    // at the header's height.
    const pages = Array.from({ length: 8 }, (_, i) => bookPage(i + 1, [2, 4, 6].includes(i + 1)));
    pages[0].unshift({ text: "Vector Calculus", x: 72, y: 720, size: 9 });
    const result = await convert(makePdf({ pages }));
    expect(result.markdown).toContain("Section 2 works through one more example in full.");
    expect(result.markdown.match(/Vector Calculus/g)?.length ?? 0).toBe(1);
  });

  it("keeps a title-page byline that is also the running head of later pages", async () => {
    const PARA = [
      "Approximately 48.8 million Medicare beneficiaries were enrolled in the",
      "prescription drug benefit program in 2021, and their claims were used",
      "to describe how often topical antifungal drugs were prescribed by each",
      "type of clinician, how much the prescriptions cost, and where they were",
    ];
    const para = (top: number, tag: string): TestPdfLine[] =>
      PARA.map((text, i) => ({ text: i === 0 ? `${tag} ${text}` : text, x: 72, y: top - i * 13, size: 11, font: "Times-Roman" }));
    const words = ["Alpha", "Bravo", "Charlie", "Delta", "Echo", "Foxtrot", "Golf", "Hotel"];
    const pages = words.map((w, i): TestPdfLine[] => {
      const n = i + 1;
      if (i === 0) {
        return [
          { text: "A Counterexample to the Tiling Conjecture", x: 150, y: 700, size: 16 },
          { text: "RACHEL GREEN AND TERENCE TAN", x: 210, y: 670, size: 10 },
          ...para(630, w),
          ...para(550, `${w} more`),
          { text: "1", x: 300, y: 40, size: 9 },
        ];
      }
      const head: TestPdfLine[] = n % 2 === 0
        ? [{ text: String(n), x: 72, y: 750, size: 9 }, { text: "RACHEL GREEN AND TERENCE TAN", x: 220, y: 750, size: 9 }]
        : [{ text: "A COUNTEREXAMPLE TO THE TILING CONJECTURE", x: 190, y: 750, size: 9 }, { text: String(n), x: 530, y: 750, size: 9 }];
      return [...head, ...para(700, w), ...para(620, `${w} more`)];
    });
    const result = await convert(makePdf({ pages }));
    // The byline on page 1 stays; the four running-head copies go.
    expect(result.markdown.match(/RACHEL GREEN AND TERENCE TAN/g)?.length ?? 0).toBe(1);
  });

  it("strips the footer of the few landscape pages in a long report", async () => {
    // 60 pages, 4 of them landscape (/Rotate 90, every line turned to read left to right on screen).
    // Their footer sits at its own place on 4 pages: under a tenth of the pages, but a footer all the same.
    const turned = (text: string, left: number, top: number, size = 11): TestPdfLine =>
      ({ text, x: top, y: left, size, turn: 1, font: "Times-Roman" });
    const rotate: Record<number, 90> = {};
    const pages = Array.from({ length: 60 }, (_, i): TestPdfLine[] => {
      const n = i + 1;
      if (n % 15 === 0) {
        rotate[n] = 90;
        return [
          turned(`Wide page ${n} opens with a table that needs the long side of the sheet.`, 72, 80),
          turned(`Its second line of page ${n} keeps this a paragraph of text.`, 72, 93),
          turned(`Lower down, page ${n} carries a second paragraph of ordinary prose.`, 72, 300),
          turned("Acme Holdings Annual Report", 72, 572, 9),
        ];
      }
      return [
        { text: `Section ${n} works through one more example in full.`, x: 72, y: 720, size: 11 },
        { text: `The second line of page ${n} keeps this a paragraph of text.`, x: 72, y: 707, size: 11 },
        { text: `Lower down, page ${n} carries a second paragraph of ordinary prose.`, x: 72, y: 400, size: 11 },
        { text: "Acme Holdings Annual Report", x: 72, y: 40, size: 9 },
      ];
    });
    const result = await convert(makePdf({ pages, rotate }));
    expect(result.markdown).toContain("Wide page 15 opens with a table");
    expect(result.markdown.match(/Acme Holdings Annual Report/g)?.length ?? 0).toBe(0);
  });

  it("strips a header that swaps sides on the odd and even pages of a five-page document", async () => {
    // Pages 1, 3 and 5 carry it on the left, pages 2 and 4 on the right: two pages share that place.
    const pages = Array.from({ length: 5 }, (_, i): TestPdfLine[] => {
      const n = i + 1;
      return [
        { text: "Quarterly Review of Economics", x: n % 2 === 1 ? 72 : 400, y: 750, size: 9 },
        { text: `Section ${n} works through one more example in full.`, x: 72, y: 690, size: 11 },
        { text: `The second line of page ${n} keeps this a paragraph of text.`, x: 72, y: 675, size: 11 },
        { text: `Lower down, page ${n} carries a second paragraph of ordinary prose.`, x: 72, y: 400, size: 11 },
      ];
    });
    const result = await convert(makePdf({ pages }));
    expect(result.markdown).toContain("Section 4 works through one more example in full.");
    expect(result.markdown.match(/Quarterly Review of Economics/g)?.length ?? 0).toBe(0);
  });

  it("still removes a one-item header that repeats on all three pages of a short document (TX-10)", async () => {
    const pages = Array.from({ length: 3 }, (_, i) => bookPage(i + 1, true));
    const result = await convert(makePdf({ pages }));
    expect(result.markdown).toContain("Section 2 works through one more example in full.");
    expect(result.markdown.match(/Vector Calculus/g)?.length ?? 0).toBe(0);
  });

  it("keeps text that opens several pages at a different height each time", async () => {
    // Clause references fold to the same text once digits are ignored.
    const pages = Array.from({ length: 6 }, (_, i) => bookPage(i + 1, false));
    for (const [page, y] of [[0, 745], [2, 735], [4, 725]] as const) {
      pages[page].unshift({ text: `GSAR 552.270-${page + 10}`, x: 72, y, size: 11 });
    }
    const result = await convert(makePdf({ pages }));
    for (const ref of ["GSAR 552.270-10", "GSAR 552.270-12", "GSAR 552.270-14"]) {
      expect(result.markdown).toContain(ref);
    }
  });

  it("keeps table-of-contents page numbers that sit in the header band", async () => {
    // Page numbers run at the top corners. The first contents line on each of
    // the two contents pages is in the same band, with its chapter number and
    // page number at the corners' x positions, but lower down.
    const pages = Array.from({ length: 12 }, (_, i): TestPdfLine[] => {
      const n = i + 1;
      return [
        { text: String(n), x: n % 2 === 0 ? 72 : 530, y: 750, size: 10 },
        { text: `Body text of page ${n} explains one more widget in plain words.`, x: 72, y: 600, size: 10 },
        { text: `A second line on page ${n} keeps this a real paragraph of text.`, x: 72, y: 586, size: 10 },
        { text: "End of the page text.", x: 72, y: 60, size: 10 },
      ];
    });
    pages[1].splice(1, 0, { text: "3", x: 72, y: 725, size: 10 }, { text: "Functions", x: 90, y: 725, size: 10 }, { text: "17", x: 530, y: 725, size: 10 });
    pages[2].splice(1, 0, { text: "9", x: 72, y: 725, size: 10 }, { text: "Case study", x: 90, y: 725, size: 10 }, { text: "83", x: 530, y: 725, size: 10 });
    const result = await convert(makePdf({ pages }));
    for (const entry of ["3", "Functions", "17", "9", "Case study", "83"]) {
      expect(result.markdown).toMatch(new RegExp(`(^|\\s)${entry}(\\s|$)`));
    }
    // The running page numbers are still stripped.
    expect(result.markdown).not.toMatch(/^(5|6|7|8)$/m);
  });

  it("keeps the page number of a contents entry on a contents page's last line", async () => {
    // Page numbers at the foot of the body pages. The two contents pages run
    // right down to the foot, so their last entry is the page's last line,
    // with its page number at the running page numbers' x and height.
    const pages = Array.from({ length: 12 }, (_, i): TestPdfLine[] => {
      const n = i + 1;
      return [
        { text: `Body text of page ${n} explains one more widget in plain words.`, x: 72, y: 600, size: 10 },
        { text: `A second line on page ${n} keeps this a real paragraph of text.`, x: 72, y: 586, size: 10 },
        { text: String(n), x: 530, y: 40, size: 10 },
      ];
    });
    for (const [page, first] of [[1, 1], [2, 30]] as const) {
      const entries: TestPdfLine[] = [{ text: "Contents", x: 72, y: 720, size: 16 }];
      for (let e = 0; e < 13; e++) {
        const y = 220 - e * 15;
        entries.push(
          { text: `${first + e}`, x: 72, y, size: 10 },
          { text: `Widget chapter ${first + e}`, x: 90, y, size: 10 },
          { text: String(10 * (first + e) + 7), x: 530, y, size: 10 },
        );
      }
      pages[page] = entries;
    }
    const result = await convert(makePdf({ pages }));
    // The last entry on each contents page (y = 40) keeps its page number.
    expect(result.markdown).toMatch(/Widget chapter 13\D+137\b/);
    expect(result.markdown).toMatch(/Widget chapter 42\D+427\b/);
    // The running page numbers are still stripped.
    expect(result.markdown).not.toMatch(/^(5|6|7|8)$/m);
  });

  it("keeps footnote labels that sit in the footer band", async () => {
    // A page number at the foot of every page, and on most pages a footnote
    // just above it whose raised label is at the left margin. Footnotes sit
    // on a grid, so the labels recur at one position on most pages too.
    const topics = ["gears", "levers", "pulleys", "springs", "valves", "pistons", "bearings", "cams", "chains", "belts"];
    const sources = ["Smith", "Jones", "Brown", "Taylor", "Wilson", "Davies", "Evans", "Thomas"];
    const pages = Array.from({ length: 10 }, (_, i): TestPdfLine[] => {
      const n = i + 1;
      const lines: TestPdfLine[] = [
        { text: `This page is about ${topics[i]} and how they fit together.`, x: 72, y: 700, size: 12 },
        { text: `Most ${topics[i]} wear out slowly when they are looked after.`, x: 72, y: 684, size: 12 },
        { text: String(n), x: 302, y: 40, size: 10 },
      ];
      if (n <= 8) {
        lines.push(
          { text: String(n + 40), x: 72, y: 62, size: 6 },
          { text: `See ${sources[i]} on ${topics[i]} for the full proof.`, x: 82, y: 60, size: 9 },
        );
      }
      return lines;
    });
    const result = await convert(makePdf({ pages }));
    for (let n = 1; n <= 8; n++) {
      // The label opens its footnote's paragraph rather than standing alone.
      expect(result.markdown).toMatch(
        new RegExp(`(^|\\n)${n + 40} See ${sources[n - 1]} on ${topics[n - 1]} for the full proof\\.`),
      );
    }
    expect(result.markdown).not.toMatch(/^(3|4|5)$/m);
  });

  // Stripping looks at each band copy's neighbours (copies of the same string
  // at its position on other pages, text on its line). A crafted PDF with
  // thousands of copies and words on one line made that quadratic, which
  // timeoutMs cannot interrupt. It must stay close to linear.
  it("handles thousands of repeated numbers and words in the bands in near-linear time", async () => {
    const word = (n: number) => {
      let out = "";
      do {
        out += String.fromCharCode(97 + (n % 26));
        n = Math.floor(n / 26);
      } while (n > 0);
      return `w${out}`;
    };
    const buildPdf = (perLine: number) => {
      const pages = Array.from({ length: 10 }, (_, p): TestPdfLine[] => {
        const lines: TestPdfLine[] = [
          { text: `Body text of page ${word(p)} explains one more widget in plain words.`, x: 72, y: 700, size: 10 },
          { text: String(p + 1), x: 302, y: 30, size: 9 },
        ];
        for (let j = 0; j < perLine; j++) {
          const x = 72 + j * 0.225 * (2000 / perLine);
          // A line of numbers alone, then a line of numbers among words, both in the footer band.
          lines.push({ text: "12", x, y: 50, size: 4 });
          lines.push({ text: j % 2 === 0 ? "34" : word(p * perLine + j), x, y: 40, size: 4 });
        }
        return lines;
      });
      return makePdf({ pages });
    };
    expect((await convert(buildPdf(500))).status).not.toBe("failed");
    // Time at 500 and at 2,000 items per line: linear work gives a ratio near 4.
    const attempt = () => scalingRatioAsync(async (n) => void (await convert(buildPdf(n))), 500);
    let best = Infinity;
    for (let i = 0; i < 3 && best >= 6; i++) best = Math.min(best, await attempt());
    expect(best).toBeLessThan(6);
  }, 120_000);
});

