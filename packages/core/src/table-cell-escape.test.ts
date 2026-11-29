// @vitest-environment node

import MarkdownIt from "markdown-it";
import { describe, expect, it } from "vitest";
import { convert } from "./converter.js";
import { tableToMarkdown } from "./detection.js";
import { makePdf, type TestPdfLine } from "./testing/make-pdf.js";

const row = (y: number, cells: string[], xs: number[]): TestPdfLine[] =>
  cells.map((text, c) => ({ text, x: xs[c] ?? 0, y, size: 10 }));
const para = (y: number): TestPdfLine[] => [
  { text: "This report sets out the figures for the year in plain words for readers.", x: 72, y, size: 10 },
  { text: "Each line of this paragraph is long enough to count as body text here.", x: 72, y: y - 13, size: 10 },
];
/** The text of every table cell as a CommonMark renderer shows it. */
const renderedCells = (markdown: string): string[] => {
  const html = new MarkdownIt().render(markdown);
  return [...html.matchAll(/<t[dh](?:\s[^>]*)?>([\s\S]*?)<\/t[dh]>/g)].map((m) => m[1].replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").trim());
};

describe("Markdown characters in table cells are escaped", () => {
  it("escapes stars and angle brackets in a table found from its columns", async () => {
    const xs = [72, 220, 370];
    const { markdown } = await convert(makePdf({
      pages: [[
        ...para(740),
        ...row(690, ["Region", "Change", "Note"], xs),
        ...row(676, ["East", "*882", "up *0.5 on last year"], xs),
        ...row(662, ["West", "*120", "see <draft> figures"], xs),
        ...row(648, ["North", "45", "no change"], xs),
        ...para(600),
      ]],
    }));
    expect(markdown).toContain("| ---");
    expect(markdown).toContain("\\*882");
    expect(markdown).toContain("\\<draft>");
    const cells = renderedCells(markdown);
    expect(cells).toContain("*882");
    expect(cells).toContain("up *0.5 on last year");
    expect(cells).toContain("see <draft> figures");
  });

  it("escapes them in a table read from drawn rules, and keeps a pipe inside its cell", async () => {
    const xs = [72, 172, 372, 472];
    const ys = [700, 680, 660, 640];
    const cell = (text: string, col: number, y: number): TestPdfLine => ({ text, x: xs[col] + 4, y, size: 10 });
    const { markdown } = await convert(makePdf({
      pages: [[
        ...para(740),
        cell("Name", 0, 686), cell("Rule", 1, 686), cell("Status", 2, 686),
        cell("ascSymbol", 0, 666), cell("! | # | * | + | _x_", 1, 666), cell("*new", 2, 666),
        cell("comment", 0, 646), cell("starts with <!-- here", 1, 646), cell("*old", 2, 646),
        ...para(600),
      ]],
      rules: [
        ...ys.map((y) => ({ page: 1, x1: 72, y1: y, x2: 472, y2: y })),
        ...xs.map((x) => ({ page: 1, x1: x, y1: 640, x2: x, y2: 700 })),
      ],
    }));
    const cells = renderedCells(markdown);
    expect(cells).toContain("! | # | * | + | _x_");
    expect(cells).toContain("*new");
    expect(cells).toContain("*old");
    expect(cells).toContain("starts with <!-- here");
  });
});

describe("tableToMarkdown", () => {
  it("escapes a pipe once, whether or not the cell was escaped before", () => {
    expect(tableToMarkdown([["a|b", "c"], ["d", "e"]])).toContain("a\\|b");
    expect(tableToMarkdown([["a\\|b", "c"], ["d", "e"]])).toContain("| a\\|b");
    expect(tableToMarkdown([["a\\|b", "c"], ["d", "e"]])).not.toContain("\\\\|");
  });
});
