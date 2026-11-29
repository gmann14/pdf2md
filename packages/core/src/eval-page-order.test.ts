// @vitest-environment node
import { describe, expect, it } from "vitest";
import { computeFidelity, ratchetFailures, toBaseline, type FidelityRow, type TextLayer } from "../../../test-corpus/fidelity";

const WORDS = Array.from({ length: 30 }, (_, i) => `word${i}`);
const layer: TextLayer = {
  pages: [{ text: WORDS.join(" "), bandNumbers: [], annotationUrls: [], links: [], internalLinkAnnotations: 0 }],
};
const row = (pages?: string[]): FidelityRow => ({ file: "a.pdf", status: "success", ...computeFidelity(layer, WORDS.join(" "), pages) });

describe("page order NID in the ratchet", () => {
  it("is absent when no per-page Markdown is given", () => {
    expect(row().pageOrderNid).toBeUndefined();
    expect(toBaseline([row()])["a.pdf"].pageOrderNid).toBeUndefined();
  });

  it("is 1 for a page in the same order", () => {
    expect(row([WORDS.join(" ")]).pageOrderNid).toBe(1);
  });

  it("fails the ratchet when the page order drops by more than 0.01", () => {
    const base = toBaseline([row([WORDS.join(" ")])])["a.pdf"];
    const shuffled = [...WORDS.slice(15), ...WORDS.slice(0, 15)].join(" ");
    const failures = ratchetFailures(row([shuffled]), base);
    expect(failures.some((f) => f.startsWith("page order NID"))).toBe(true);
    expect(ratchetFailures(row([WORDS.join(" ")]), base)).toEqual([]);
  });

  it("fails when the baseline has a page order score and the run has none", () => {
    // No per-page Markdown must not switch the check off without a word.
    const base = toBaseline([row([WORDS.join(" ")])])["a.pdf"];
    expect(ratchetFailures(row(), base).join("\n")).toMatch(/page order NID: baseline 1\.0000, now not measured/);
  });

  it("does not fail when the baseline has no page order score", () => {
    const base = toBaseline([row()])["a.pdf"];
    expect(ratchetFailures(row([[...WORDS].reverse().join(" ")]), base)).toEqual([]);
  });
});
