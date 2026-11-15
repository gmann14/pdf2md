// @vitest-environment node

import { describe, expect, it } from "vitest";
import { computeFidelity, mergeBaseline, ratchetFailures, toBaseline, type FidelityRow, type TextLayer } from "../../../test-corpus/fidelity";

const layer = (text: string): TextLayer => ({ pages: [{ text, bandNumbers: [], annotationUrls: [], links: [], internalLinkAnnotations: 0 }] });
const SOURCE = "one two three four five six seven eight nine ten";

describe("word precision", () => {
  it("is 1 when the output is exactly the source", () => {
    const m = computeFidelity(layer(SOURCE), SOURCE);
    expect(m.wordPrecision).toBe(1);
    expect(m.extraWords).toBe(0);
  });

  it("falls to 0.5 when the document is output twice, although recall stays 1", () => {
    const m = computeFidelity(layer(SOURCE), `${SOURCE}\n\n${SOURCE}`);
    expect(m.wordRecall).toBe(1);
    expect(m.wordPrecision).toBeCloseTo(0.5, 4);
    expect(m.extraWords).toBe(10);
  });

  it("counts invented words", () => {
    const m = computeFidelity(layer(SOURCE), `${SOURCE}\n\nlorem ipsum dolor sit amet`);
    expect(m.wordPrecision).toBeCloseTo(0.6667, 4);
    expect(m.extraWords).toBe(5);
  });

  it("reports one- and two-letter fragments separately", () => {
    const m = computeFidelity(layer("theta sigma value"), "th eta sigma value");
    expect(m.extraWords).toBe(2);
    expect(m.fragmentRatePer10k).toBeCloseTo(2500, 0); // "th" is a fragment; "eta" has three letters. 1 of 4 output tokens.
  });

  it("does not count HTML comments such as page markers as extra words", () => {
    const m = computeFidelity(layer(SOURCE), `<!-- page 1 -->\n${SOURCE}`);
    expect(m.extraWords).toBe(0);
  });

  it("the ratchet fails when precision drops below the baseline", () => {
    const m = computeFidelity(layer(SOURCE), `${SOURCE}\n\n${SOURCE}`);
    const row: FidelityRow = { file: "x.pdf", status: "success", ...m };
    const base = { wordRecall: 1, numericRecall: 1, linkPrecision: 1, spaceBeforePunctPer10k: 0, wordPrecision: 1 };
    expect(ratchetFailures(row, base).join("\n")).toMatch(/word precision/);
  });
});

describe("link precision ratchet", () => {
  const base = { wordRecall: 1, numericRecall: 1, spaceBeforePunctPer10k: 0, wordPrecision: 1, linkPrecision: 24 / 25, unsupportedLinks: 1 };
  const row = (unsupportedLinks: number, linkPrecision: number): FidelityRow => ({
    file: "x.pdf",
    status: "success",
    ...computeFidelity(layer(SOURCE), SOURCE),
    linkPrecision,
    unsupportedLinks,
  });

  it("accepts a lower rate when two good links merge into one and no new link is unsupported", () => {
    expect(ratchetFailures(row(1, 23 / 24), base)).toEqual([]);
  });

  it("fails when a new unsupported link appears", () => {
    expect(ratchetFailures(row(2, 24 / 26), base).join("\n")).toMatch(/unsupported link/);
  });

  it("still uses the rate when the baseline has no count", () => {
    const { unsupportedLinks: _ignored, ...old } = base;
    expect(ratchetFailures(row(1, 23 / 24), old).join("\n")).toMatch(/link precision/);
  });

  it("keeps a refused drop in link precision failing after a baseline with no count is updated", () => {
    // The old baseline has no count. The update refuses the lower rate, so it must not
    // write the count either: the count would excuse that same lower rate from then on.
    const { unsupportedLinks: _ignored, ...old } = base;
    const worse = row(1, 20 / 21);
    const { baseline: merged, refused } = mergeBaseline({ "x.pdf": old }, toBaseline([worse]), new Map());
    expect(refused.join("\n")).toMatch(/linkPrecision/);
    expect(ratchetFailures(worse, merged["x.pdf"]).join("\n")).toMatch(/link precision/);
  });

  it("adds the count to a baseline with no count when the rate did not fall", () => {
    const { unsupportedLinks: _ignored, ...old } = base;
    const { baseline: merged, refused } = mergeBaseline({ "x.pdf": old }, toBaseline([row(1, 24 / 25)]), new Map());
    expect(refused).toEqual([]);
    expect(merged["x.pdf"].unsupportedLinks).toBe(1);
  });
});
