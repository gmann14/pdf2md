// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
  compareToBaseline,
  type ReferenceBaseline,
  type ReferenceResult,
  type TestOutcome,
} from "../../../test-corpus/reference/run";

const outcome = (id: string, pass: boolean): TestOutcome => ({
  test: { id, pdf: "x.pdf", page: 1, type: "present", text: id },
  pass,
});

const result = (outcomes: TestOutcome[]): ReferenceResult => ({ converter: "pdf2md", outcomes, conversionErrors: {} });

describe("reference ratchet", () => {
  const baseline: ReferenceBaseline = { converter: "pdf2md", passed: 2, total: 3, passingIds: ["a", "b"] };

  it("fails when a test in the baseline's passing list now fails, even if the count is unchanged", () => {
    const now = result([outcome("a", false), outcome("b", true), outcome("c", true)]);
    const verdict = compareToBaseline(now, baseline);
    expect(verdict.newlyFailing).toEqual(["a"]);
    expect(verdict.ok).toBe(false);
  });

  it("passes when every baseline id still passes and more pass", () => {
    const now = result([outcome("a", true), outcome("b", true), outcome("c", true)]);
    expect(compareToBaseline(now, baseline)).toMatchObject({ ok: true, passed: 3, newlyFailing: [] });
  });

  it("lets a known-failing test with a reason stay red without failing the gate", () => {
    const withKnown = { ...baseline, knownFailing: [{ id: "a", reason: "table split over two pages", date: "2026-11-10" }] };
    const now = result([outcome("a", false), outcome("b", true), outcome("c", true)]);
    expect(compareToBaseline(now, withKnown).ok).toBe(true);
  });

  // The corpus test also compared the pass count with `baseline.passed`, outside this function. A
  // known-failing test that fails lowers the count, so the gate failed although `ok` was true.
  it("does not count a known-failing test against the pass count", () => {
    const withKnown = { ...baseline, knownFailing: [{ id: "a", reason: "table split over two pages", date: "2026-11-10" }] };
    const now = result([outcome("a", false), outcome("b", true), outcome("c", false)]);
    expect(compareToBaseline(now, withKnown)).toMatchObject({ ok: true, passed: 1, minPassed: 1 });
  });

  it("fails when fewer tests pass than the baseline count, even if no listed id fails", () => {
    // A baseline edited by hand: an id taken out of the list, the count left alone.
    const edited: ReferenceBaseline = { converter: "pdf2md", passed: 3, total: 3, passingIds: ["a", "b"] };
    const now = result([outcome("a", true), outcome("b", true), outcome("c", false)]);
    expect(compareToBaseline(now, edited)).toMatchObject({ ok: false, passed: 2, minPassed: 3, newlyFailing: [] });
  });

  it("fails when a baseline id no longer exists in the cases (renamed or deleted)", () => {
    const now = result([outcome("b", true), outcome("c", true)]);
    const verdict = compareToBaseline(now, baseline);
    expect(verdict.newlyFailing).toEqual(["a"]);
    expect(verdict.ok).toBe(false);
  });
});
