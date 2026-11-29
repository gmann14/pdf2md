// @vitest-environment node
import { describe, expect, it } from "vitest";
import { validityCounts, validityProblems } from "../../../eval/metrics/validity";

const found = (markdown: string) => validityProblems(markdown).map((problem) => `${problem.rule}@${problem.line}`);

describe("Markdown validity", () => {
  it("accepts well-formed output", () => {
    expect(found("# Title\n\nSome **bold** and 5 \\* 3 and `a * b`\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n")).toEqual([]);
  });

  it("flags a pipe line that is not a table", () => {
    expect(found("Text\n\n| stray line\n\nMore\n")).toEqual(["stray-pipe-line@3"]);
  });

  it("flags table rows with the wrong number of cells", () => {
    expect(found("| A | B |\n| --- | --- |\n| 1 | 2 | 3 |\n| 4 |\n")).toEqual(["ragged-table-row@3", "ragged-table-row@4"]);
  });

  it("flags one-column and mostly-empty tables, at the line the table starts", () => {
    expect(found("Intro.\n\n| A |\n| --- |\n| x |\n")).toEqual(["one-column-table@3"]);
    const sparse = "| A | B | C |\n| --- | --- | --- |\n|  |  |  |\n|  |  |  |\n| x |  |  |\n";
    expect(found(sparse)).toEqual(["mostly-empty-table@1"]);
    expect(found("| A | B |\n| --- | --- |\n| 1 | 2 |\n")).toEqual([]);
  });

  it("flags an unclosed code fence", () => {
    expect(found("```js\nlet a = 1;\n")).toEqual(["unclosed-fence@1"]);
  });

  it("flags an asterisk that formed no emphasis", () => {
    expect(found("Some **bold text\n")).toEqual(["unpaired-asterisk@1"]);
  });

  it("flags empty headings and empty links", () => {
    expect(found("# \n\n[](https://x.org) [a]()\n")).toEqual(["empty-heading@1", "empty-link@3", "empty-link@3"]);
  });

  it("flags text that parses as HTML", () => {
    expect(found("<div>x</div>\n\nA <b>c</b>\n")).toEqual(["raw-html@1", "raw-html@3", "raw-html@3"]);
  });

  it("flags control and replacement characters", () => {
    expect(found("a\u0001b �\n")).toEqual(["control-character@1", "replacement-character@1"]);
  });

  // The fidelity gate passes the whole output, front matter included. A title is not Markdown.
  it("does not parse YAML front matter as Markdown, and keeps line numbers", () => {
    const frontMatter = '---\ntitle: "Report* <draft> 5 * 3"\nauthor: A | B\n---\n\n';
    expect(found(`${frontMatter}Body text.\n`)).toEqual([]);
    expect(found(`${frontMatter}Some **bold text\n`)).toEqual(["unpaired-asterisk@6"]);
    expect(found('---\ntitle: "bad \uFFFD"\n---\n\nBody\n')).toEqual(["replacement-character@2"]);
  });

  it("accepts HTML comments, such as the converter's own page markers", () => {
    expect(found("<!-- page 1 -->\n\nText <!-- note --> more.\n\n<!-- page 2 -->\n")).toEqual([]);
    expect(found("<!-- page 1 --><div>x</div>\n")).toEqual(["raw-html@1"]);
  });

  it("catches what the unbalanced-markers mutation adds", () => {
    expect(validityCounts("Body text.\n\n**Open bold\n| |\n")).toEqual({ "stray-pipe-line": 1, "unpaired-asterisk": 1 });
  });
});
