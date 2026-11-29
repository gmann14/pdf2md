// @vitest-environment node
import { describe, expect, it } from "vitest";
import { convert } from "./converter.js";
import { buildHyphenVocabulary, lineEndHyphen } from "./detection.js";
import { makePdf } from "./testing/make-pdf.js";

async function markdownOf(lines: string[]): Promise<string> {
  const pdf = makePdf({
    pages: [lines.map((text, i) => ({ text, x: 72, y: 700 - i * 14, size: 11 }))],
  });
  return (await convert(pdf)).markdown;
}

describe("a line-end hyphen follows the document's own spelling", () => {
  it("keeps the hyphen of a compound the document spells with a hyphen elsewhere", async () => {
    const md = await markdownOf([
      "A well-known method is described in this report and it is used",
      "again in the next section as a well-",
      "known approach to the problem of floating-point sums.",
      "The old code was changed and the conver-",
      "sion finished before the end of the day.",
    ]);
    expect(md.match(/well-known/g)?.length).toBe(2);
    expect(md).toContain("conversion");
    expect(md).not.toContain("wellknown");
  });
});

describe("buildHyphenVocabulary", () => {
  const vocab = buildHyphenVocabulary([
    { str: "A (well-known) method, floating-point sums" },
    { str: "and a line-" },
    { str: "ending 3-D" },
  ]);

  it("collects compounds and plain words, lower-cased and without punctuation", () => {
    expect(vocab.compounds.has("well-known")).toBe(true);
    expect(vocab.compounds.has("floating-point")).toBe(true);
    expect(vocab.words.has("method")).toBe(true);
  });

  it("ignores a token that ends in a hyphen and tokens with digits", () => {
    expect(vocab.compounds.has("line-")).toBe(false);
    expect(vocab.words.has("line")).toBe(false);
    expect(vocab.compounds.has("3-d")).toBe(false);
  });

  it("keeps a hyphen the vocabulary shows, and drops one it does not", () => {
    expect(lineEndHyphen("a well-", "known approach", vocab)).toEqual({ hyphen: true, space: false });
    expect(lineEndHyphen("the conver-", "sion", vocab)).toEqual({ hyphen: false, space: false });
    expect(lineEndHyphen("a well-", "known approach")).toEqual({ hyphen: false, space: false });
  });
});
