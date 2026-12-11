// @vitest-environment node
import { describe, expect, it } from "vitest";
import { GENERATED_FIXTURES, fixture, sentence } from "../../../eval/fixtures/generated";
import { extractTextLayer, wordTokens } from "../../../test-corpus/fidelity";
import { convert } from "./converter.js";

describe("generated fixtures", () => {
  it("has the expected set", () => {
    expect(GENERATED_FIXTURES.map((f) => f.name)).toEqual([
      "two-columns",
      "three-columns",
      "borderless-table",
      "headings-by-size",
      "nested-list",
      "code-block",
      "ruled-table",
      "footnotes",
      "outline",
      "custom-encoding",
    ]);
  });

  it("builds the same bytes every time", () => {
    expect(sentence(1, 6)).toBe(sentence(1, 6));
    expect(sentence(1, 6)).not.toBe(sentence(2, 6));
    expect(fixture("two-columns").pdf.length).toBeGreaterThan(1000);
  });

  it("throws for an unknown name", () => {
    expect(() => fixture("no-such-fixture")).toThrow(/no generated fixture/);
  });

  for (const f of GENERATED_FIXTURES) {
    it(`${f.name}: every word of the known answer is in the PDF text layer`, async () => {
      const layer = await extractTextLayer(f.pdf.slice());
      const have = new Set(wordTokens(layer.pages.map((page) => page.text).join(" ")));
      const missing = wordTokens(f.readingOrder.join(" ")).filter((word) => !have.has(word));
      expect(missing).toEqual([]);
    });

    it(`${f.name}: converts without an error`, async () => {
      const result = await convert(f.pdf.slice());
      expect(result.status).toBe("success");
      expect(result.markdown.length).toBeGreaterThan(20);
    });
  }

  it("custom-encoding: convert returns the Unicode text, with fi as two letters", async () => {
    const f = fixture("custom-encoding");
    const result = await convert(f.pdf.slice());
    const text = result.markdown.replace(/\s+/g, " ");
    for (const line of f.readingOrder) expect(text).toContain(line);
    expect(text).not.toContain("\uFB01");
  });

  it("outline: the bookmarks list the same four headings", async () => {
    const { getPdfjs } = await import("./pdf-compat.js");
    const { getDocument } = await getPdfjs();
    const doc = await getDocument({ data: fixture("outline").pdf.slice() }).promise;
    const outline = await doc.getOutline();
    await doc.destroy();
    expect(outline?.map((entry: { title: string }) => entry.title)).toEqual(["Annual Report"]);
    expect(outline?.[0]?.items.map((entry: { title: string }) => entry.title)).toEqual(["Methods", "Results"]);
    expect(outline?.[0]?.items[0]?.items.map((entry: { title: string }) => entry.title)).toEqual(["Data sources"]);
  });
});
