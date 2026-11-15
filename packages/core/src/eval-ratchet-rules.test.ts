// @vitest-environment node

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  WAIVERS_PATH,
  floorFailures,
  mergeBaseline,
  type FloorWaiver,
  ratchetFailures,
  type FidelityBaseline,
  type FidelityRow,
} from "../../../test-corpus/fidelity";

const row = (over: Partial<FidelityRow>): FidelityRow => ({
  file: "x.pdf", status: "success", sourceWords: 10_000, wordRecall: 0.995, sourceNumbers: 10, numericRecall: 1,
  linkAnnotations: 0, bareUrls: 0, outputLinks: 0, linkPrecision: 1, outputWords: 10_000, spaceBeforePunct: 0,
  spaceBeforePunctPer10k: 0, boldSpans: 0, italicSpans: 0, codeFences: 0,
  wordPrecision: 0.999, extraWords: 10, fragmentRatePer10k: 0, linkRecall: undefined, linkTargetAccuracy: undefined,
  internalLinkAnnotations: 0, sourceLinks: 0, validity: {}, ...over,
} as FidelityRow);
const base = { wordRecall: 0.995, numericRecall: 1, linkPrecision: 1, spaceBeforePunctPer10k: 0, wordPrecision: 0.999 };

const PDF_DIR = join(WAIVERS_PATH, "..", "real-pdfs");

describe("fidelity ratchet rules", () => {
  it("fails when 40 of 10,000 words are lost (0.4 points), which the old 0.5-point tolerance let through", () => {
    expect(ratchetFailures(row({ wordRecall: 0.991 }), base).join("\n")).toMatch(/word recall/);
  });

  it("allows a loss of up to max(3, 0.05% of source words)", () => {
    expect(ratchetFailures(row({ wordRecall: 0.9946 }), base)).toEqual([]); // 4 words of an allowed 5
    expect(ratchetFailures(row({ wordRecall: 0.9944 }), base).join("\n")).toMatch(/word recall/); // 6 words
  });

  it("applies absolute floors unless a dated waiver names the PDF and metric", () => {
    const low = row({ file: "low.pdf", wordRecall: 0.93 });
    expect(floorFailures(low, []).join("\n")).toMatch(/word recall 93\.00% is below the floor 99\.00%/);
    const waiver = { file: "low.pdf", metric: "wordRecall" as const, floor: 0.92, reason: "running headers, see EV-16", date: "2026-11-10" };
    expect(floorFailures(low, [waiver])).toEqual([]);
    expect(floorFailures(row({ file: "low.pdf", wordRecall: 0.91 }), [waiver]).join("\n")).toMatch(/waived floor 92\.00%/);
  });

  it("keeps the better number when a baseline is updated, unless the regression is allowed with a reason", () => {
    const old: FidelityBaseline = { "x.pdf": { ...base } };
    const fresh: FidelityBaseline = { "x.pdf": { ...base, wordRecall: 0.98 }, "new.pdf": { ...base } };
    const kept = mergeBaseline(old, fresh, new Map());
    expect(kept.baseline["x.pdf"].wordRecall).toBe(0.995);
    expect(kept.baseline["new.pdf"].wordRecall).toBe(0.995);
    expect(kept.refused).toEqual(["x.pdf wordRecall 0.98 < 0.995"]);
    const allowed = mergeBaseline(old, fresh, new Map([["x.pdf", "table now emitted as a table; header row words no longer doubled"]]));
    expect(allowed.baseline["x.pdf"].wordRecall).toBe(0.98);
    expect(allowed.refused).toEqual([]);
  });

  it("fails when a baseline entry lacks a number, instead of comparing with NaN and passing", () => {
    const bad = row({ wordRecall: 0.1, numericRecall: 0, spaceBeforePunctPer10k: 900 });
    expect(ratchetFailures(bad, {} as FidelityBaseline[string]).join("\n")).toMatch(/baseline has no wordRecall/);
    const typo = { ...base, numericRecall: undefined } as unknown as FidelityBaseline[string];
    expect(ratchetFailures(bad, typo).join("\n")).toMatch(/baseline has no numericRecall/);
    const nulled = { ...base, wordPrecision: null } as unknown as FidelityBaseline[string];
    expect(ratchetFailures(row({ wordPrecision: 0.5 }), nulled).join("\n")).toMatch(/baseline has no wordPrecision/);
  });

  it("fails when a PDF whose baseline output had no links now outputs links the PDF does not have", () => {
    const noLinks = { wordRecall: 0.995, numericRecall: 1, spaceBeforePunctPer10k: 0, wordPrecision: 0.999 };
    expect(ratchetFailures(row({ outputLinks: 5, linkPrecision: 0 }), noLinks).join("\n")).toMatch(/link precision 0\.0%/);
    expect(ratchetFailures(row({ outputLinks: 5, linkPrecision: 1 }), noLinks)).toEqual([]);
    expect(ratchetFailures(row({ outputLinks: 0, linkPrecision: undefined }), noLinks)).toEqual([]);
  });

  it("refuses a link metric that has nothing left to measure, and lets an allowed one go", () => {
    const linked = { ...base, linkRecall: 0.9, linkTargetAccuracy: 1 };
    const old: FidelityBaseline = { "x.pdf": linked };
    // Every link dropped: recall 0, and no precision or target accuracy to report.
    const fresh: FidelityBaseline = { "x.pdf": { wordRecall: 0.995, numericRecall: 1, spaceBeforePunctPer10k: 0, wordPrecision: 0.999, linkRecall: 0 } };
    const kept = mergeBaseline(old, fresh, new Map());
    expect(kept.baseline["x.pdf"]).toEqual(linked);
    expect(kept.refused).toEqual(["x.pdf linkPrecision none < 1", "x.pdf linkRecall 0 < 0.9", "x.pdf linkTargetAccuracy none < 1"]);
    const allowed = mergeBaseline(old, fresh, new Map([["x.pdf", "links removed on purpose in this test"]]));
    expect(allowed.baseline["x.pdf"]).toEqual(fresh["x.pdf"]);
    // The gate must be green on the merged baseline, or an allowed regression could never be accepted.
    const now = row({ sourceLinks: 3, linkRecall: 0, linkPrecision: undefined, linkTargetAccuracy: undefined });
    expect(ratchetFailures(now, allowed.baseline["x.pdf"])).toEqual([]);
  });

  it("refuses to write a first link precision below 1 into a baseline that had no links", () => {
    const noLinks = { wordRecall: 0.995, numericRecall: 1, spaceBeforePunctPer10k: 0 };
    const merged = mergeBaseline({ "x.pdf": noLinks }, { "x.pdf": { ...noLinks, linkPrecision: 0.4 } }, new Map());
    expect(merged.refused).toEqual(["x.pdf linkPrecision 0.4 < 1"]);
    expect(merged.baseline["x.pdf"].linkPrecision).toBeUndefined();
    expect(mergeBaseline({ "x.pdf": noLinks }, { "x.pdf": { ...noLinks, linkPrecision: 1 } }, new Map()).baseline["x.pdf"].linkPrecision).toBe(1);
  });
});

describe("fidelity waivers file", () => {
  const MAX_WAIVERS = 17;
  const waivers = JSON.parse(readFileSync(WAIVERS_PATH, "utf-8")) as FloorWaiver[];

  it("does not grow without editing MAX_WAIVERS in the same pull request", () => {
    expect(waivers.length).toBeLessThanOrEqual(MAX_WAIVERS);
  });

  it("gives every waiver a reason, a valid date and an existing tracked PDF", () => {
    for (const w of waivers) {
      expect(w.reason.trim().length, `${w.file} reason`).toBeGreaterThan(0);
      expect(w.date, `${w.file} date`).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(Number.isNaN(Date.parse(w.date)), `${w.file} date`).toBe(false);
      expect(existsSync(join(PDF_DIR, w.file)), `${w.file} exists`).toBe(true);
    }
  });
});
