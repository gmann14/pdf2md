// @vitest-environment node
import { describe, expect, it } from "vitest";
import { convert } from "./converter.js";
import { escapeLineStart, escapeMarkdownText, findBareUrls, type EscapeContext } from "./escape.js";
import { makePdf, type TestPdfLine } from "./testing/make-pdf.js";
import { bestRatio, prebuilt, scalingRatio } from "./testing/scaling.js";

const R = String.raw;

const rows: [string, EscapeContext, string][] = [
  ["Use *args and **kwargs", "inline", R`Use \*args and \*\*kwargs`],
  ["2 * 3 = 6 and 2 ** 3 = 8", "inline", "2 * 3 = 6 and 2 ** 3 = 8"],
  ["p < 0.05*", "inline", R`p < 0.05\*`],
  ["testing*** whenever possible", "inline", R`testing\*\*\* whenever possible`],
  ["my_var_name", "inline", "my_var_name"],
  ["The __init__ method", "inline", R`The \_\_init\_\_ method`],
  ["_private and file_", "inline", R`\_private and file\_`],
  ["Name: ________", "inline", "Name: ________"],
  ["a _ b", "inline", "a _ b"],
  ["<EOS>", "inline", R`\<EOS>`],
  ["Wrap it in <div> or </div>", "inline", R`Wrap it in \<div> or \</div>`],
  ["<SEQ=300><ACK=100>", "inline", R`\<SEQ=300>\<ACK=100>`],
  ["a < b and x<y", "inline", R`a < b and x\<y`],
  ["<-- ESTABLISHED", "inline", "<-- ESTABLISHED"],
  ["<https://x.y>", "inline", "<https://x.y>"],
  ["<!-- note -->", "inline", R`\<!-- note -->`],
  ["AT&T and R&D", "inline", "AT&T and R&D"],
  ["&amp; and &#169; and &copy;", "inline", R`\&amp; and \&#169; and \&copy;`],
  ["Costs were ~~struck~~ at ~5%", "inline", R`Costs were \~\~struck\~\~ at ~5%`],
  ["a `tick` here", "inline", R`a \`tick\` here`],
  [R`C:\temp\file`, "inline", R`C:\temp\file`],
  [R`a\*b`, "inline", R`a\\\*b`],
  ["ends with \\", "inline", "ends with \\\\"],
  ["[link](url)", "inline", R`[link\](url)`],
  ["as shown in [1] and [2, 3]", "inline", "as shown in [1] and [2, 3]"],
  ["[^1] is a note", "inline", R`\[^1] is a note`],
  ["see https://example.com/a_b/__init__.py now", "inline", "see https://example.com/a_b/__init__.py now"],
  ["https://en.wikipedia.org/wiki/Foo_(bar).", "inline", "https://en.wikipedia.org/wiki/Foo_(bar)."],
  ["costs $5 and $10", "inline", "costs $5 and $10"],
  ["# of units sold", "paragraph-start", R`\# of units sold`],
  ["#hashtag", "paragraph-start", "#hashtag"],
  ["> 50% of respondents", "paragraph-start", R`\> 50% of respondents`],
  ["+ 5% growth", "paragraph-start", R`\+ 5% growth`],
  ["+5% growth", "paragraph-start", "+5% growth"],
  ["- 12 units", "paragraph-start", R`\- 12 units`],
  ["-12 units", "paragraph-start", "-12 units"],
  ["* note on the method", "paragraph-start", R`\* note on the method`],
  ["1986. That was the year", "paragraph-start", R`1986\. That was the year`],
  ["3) third point", "paragraph-start", R`3\) third point`],
  ["1986.5 was the mean", "paragraph-start", "1986.5 was the mean"],
  ["2023 was a good year", "paragraph-start", "2023 was a good year"],
  ["---", "paragraph-start", R`\---`],
  ["- - -", "paragraph-start", R`\- - -`],
  ["___", "paragraph-start", R`\___`],
  ["***", "paragraph-start", R`\*\*\*`],
  ["=====", "paragraph-start", R`\=====`],
  ["[1]: Smith 1999", "paragraph-start", R`\[1]: Smith 1999`],
  ["[1] Smith 1999", "paragraph-start", "[1] Smith 1999"],
  ["Using C #", "heading", R`Using C \#`],
  ["Using C#", "heading", "Using C#"],
  ["Using 2**10 and x**y", "heading", R`Using 2\*\*10 and x\*\*y`],
  ["1. Introduction", "heading", "1. Introduction"],
  ["# parameters", "heading", "# parameters"],
  ["a|b", "table-cell", R`a\|b`],
  ["a*b and c_d", "table-cell", R`a\*b and c_d`],
  ["<b>x</b>", "table-cell", R`\<b>x\</b>`],
  ["line one\nline two", "table-cell", "line one line two"],
  ["a|b", "inline", "a|b"],
  ["see item 3]", "link-text", R`see item 3\]`],
  ["Annex [A] here", "link-text", R`Annex \[A\] here`],
  ["https://example.com/a_b/__init__.py", "link-text", R`https://example.com/a_b/\_\_init\_\_.py`],
  ["https://example.com/a b(c", "link-url", "<https://example.com/a b(c>"],
  ["https://en.wikipedia.org/wiki/Foo_(bar)", "link-url", "https://en.wikipedia.org/wiki/Foo_(bar)"],
  ["https://example.com/a)b", "link-url", "<https://example.com/a)b>"],
  ["https://example.com/a<b>", "link-url", "https://example.com/a%3Cb%3E"],
  ["https://example.com/__init__.py", "link-url", "https://example.com/__init__.py"],
];

describe("escapeMarkdownText", () => {
  it.each(rows)("%j in %s becomes %j", (input, context, expected) => {
    expect(escapeMarkdownText(input, context)).toBe(expected);
  });
});

// Added with IN-1: once one "*" is escaped, a lone "*" between spaces is escaped
// too, so no bare "*" is left among escaped ones (the validity gate counts them).
describe("escapeMarkdownText with a star-rich text", () => {
  it.each([
    ["* * * * Writers find it useful", "inline", R`\* \* \* \* Writers find it useful`],
    ["poisson *= lambda / i; z * (q / p)", "inline", R`poisson \*= lambda / i; z \* (q / p)`],
  ] as [string, EscapeContext, string][])("%j in %s becomes %j", (input, context, expected) => {
    expect(escapeMarkdownText(input, context)).toBe(expected);
  });
});

describe("findBareUrls", () => {
  const urls = (text: string) => findBareUrls(text).map((s) => text.slice(s.start, s.end));

  it.each([
    ["See https://example.com/a.", ["https://example.com/a"]],
    ["(see https://example.com/a)", ["https://example.com/a"]],
    ["Visit https://example.com/a, then go.", ["https://example.com/a"]],
    [
      "https://en.wikipedia.org/wiki/Rust_(programming_language) is the page",
      ["https://en.wikipedia.org/wiki/Rust_(programming_language)"],
    ],
    ["https://doi.org/10.1016/0376-5075(78)90002-1", ["https://doi.org/10.1016/0376-5075(78)90002-1"]],
    ["http://www.weidai.com/bmoney.txt, 1998.", ["http://www.weidai.com/bmoney.txt"]],
    ["see https://example.com/a?x=1&y=2!", ["https://example.com/a?x=1&y=2"]],
    ["https://", []],
  ] as [string, string[]][])("%j", (text, expected) => {
    expect(urls(text)).toEqual(expected);
  });
});

describe("convert escapes Markdown characters in PDF text", () => {
  it("keeps six tricky paragraphs as literal text", async () => {
    const texts = [
      "Use *args and **kwargs with my_var_name and __init__ here",
      "# of units sold in the quarter was high",
      "> 50% of respondents agreed with it",
      "Wrap it in <div> or <script>alert(1)</script> tags",
      "+ 5% growth was reported for the year",
      "Costs were ~~struck~~ and a `tick` was shown",
    ];
    const lines: TestPdfLine[] = texts.map((text, i) => ({ text, x: 72, y: 700 - i * 40, size: 11 }));
    const result = await convert(makePdf({ pages: [lines] }));
    const md = result.markdown;
    expect(md).toContain(R`Use \*args and \*\*kwargs with my_var_name and \_\_init\_\_ here`);
    expect(md).toContain(R`\# of units sold in the quarter was high`);
    expect(md).toContain(R`\> 50% of respondents agreed with it`);
    expect(md).toContain(R`Wrap it in \<div> or \<script>alert(1)\</script> tags`);
    expect(md).toContain(R`\+ 5% growth was reported for the year`);
    expect(md).toContain(R`Costs were \~\~struck\~\~ and a \`tick\` was shown`);
  });
});

describe("escapeLineStart after a list marker has been removed", () => {
  it.each([
    ["* marks a required field", R`\* marks a required field`],
    ["* * *", R`\* * *`],
    ["*", R`\*`],
    ["*emphasis* written by the converter", "*emphasis* written by the converter"],
    ["**bold** written by the converter", "**bold** written by the converter"],
    [R`\* already escaped`, R`\* already escaped`],
  ])("%j becomes %j", (input, expected) => {
    expect(escapeLineStart(input)).toBe(expected);
  });

  it("keeps a star that opens the text of a numbered item", async () => {
    const lines: TestPdfLine[] = [
      { text: "Plain body prose sets the body font for this page of the document here.", x: 72, y: 740, size: 11 },
      { text: "1. * marks a field that every applicant has to fill in before sending.", x: 72, y: 690, size: 11 },
    ];
    const result = await convert(makePdf({ pages: [lines] }));
    expect(result.markdown).toContain(R`1. \* marks a field that every applicant has to fill in before sending.`);
  });
});

describe("a bare URL next to an escaped character", () => {
  it("is linked without the backslash of the escape that follows it", async () => {
    const texts = [
      "GET https://api.example.com/users/<id>/posts returns the posts of one user.",
      "The data are at https://example.com/data* and were checked by the authors.",
    ];
    const lines: TestPdfLine[] = texts.map((text, i) => ({ text, x: 72, y: 700 - i * 40, size: 11 }));
    const md = (await convert(makePdf({ pages: [lines] }))).markdown;
    expect(md).toContain(R`[https://api.example.com/users/](https://api.example.com/users/)\<id>/posts`);
    expect(md).toContain(R`[https://example.com/data](https://example.com/data)\* and`);
  });
});

describe("line breaks in heading, table cell and link text", () => {
  it.each([
    ["a \n \n b", "heading", "a b"],
    ["a\r\n  b\n\nc", "table-cell", "a b c"],
    ["\nabc\n", "link-text", " abc "],
    ["no break   here", "table-cell", "no break   here"],
  ] as [string, EscapeContext, string][])("%j in %s becomes %j", (input, context, expected) => {
    expect(escapeMarkdownText(input, context)).toBe(expected);
  });

  it("takes linear time on a long run of spaces", () => {
    const spaces = prebuilt((n) => `a${" ".repeat(n)}b`);
    const ratio = bestRatio(() => scalingRatio((n) => void escapeMarkdownText(spaces(n), "heading"), 5_000));
    expect(ratio).toBeLessThan(8);
  });
});
