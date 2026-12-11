// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { bestRatio, prebuilt, scalingRatio, scalingRatioAsync } from "./testing/scaling.js";

/** The highest of a few measurements: a slow path is shown by any clear run, and one noisy run on a busy machine must not hide it. */
function highestRatio(measure: () => number, attempts = 4): number {
  let highest = 0;
  for (let i = 0; i < attempts && highest <= 10; i++) highest = Math.max(highest, measure());
  return highest;
}

async function highestRatioAsync(measure: () => Promise<number>, attempts = 4): Promise<number> {
  let highest = 0;
  for (let i = 0; i < attempts && highest <= 10; i++) highest = Math.max(highest, await measure());
  return highest;
}

const here = dirname(fileURLToPath(import.meta.url));
const self = fileURLToPath(import.meta.url);

// A test may not read a clock at all: every way of timing work by hand starts with one of these.
// Time work with testing/scaling.ts (CPU time, ratios). A line that needs a clock for another reason
// (a file name, a date field) says so with a `clock-ok: <reason>` comment.
const CLOCK_READ = /\b(?:performance\.now|Date\.now|process\.hrtime(?:\.bigint)?)\s*\(|\bconsole\.time(?:End)?\s*\(/;
// A time that something else measured (`stats.processingMs`, `elapsed`), compared with a fixed limit.
const TIME_LIMIT = /expect\([^)]*(?:Ms|[Ee]lapsed|[Dd]uration)\b[^)]*\)\s*\.toBeLessThan(?:OrEqual)?\(/;

/** 1-based numbers of the lines that time work against the wall clock. */
function wallClockLines(source: string): number[] {
  const hits: number[] = [];
  source.split("\n").forEach((line, index) => {
    if (line.includes("clock-ok:")) return;
    if (CLOCK_READ.test(line) || TIME_LIMIT.test(line)) hits.push(index + 1);
  });
  return hits;
}

/** Every test file under `dir`, at any depth. */
function testFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return testFiles(path);
    return /\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

describe("timing tests", () => {
  it("has no assertion on absolute milliseconds in the unit suite", () => {
    const hits: string[] = [];
    const files = testFiles(here).filter((path) => path !== self);
    expect(files.length).toBeGreaterThan(20);
    for (const path of files) {
      for (const line of wallClockLines(readFileSync(path, "utf8"))) hits.push(`${relative(here, path)}:${line}`);
    }
    expect(hits).toEqual([]);
  });

  // The first guard only knew `expect(performance.now() - start)` and `expect(elapsed)` with
  // `toBeLessThan`, in files directly in this folder. Each line below got past it.
  it.each([
    "const ms = performance.now() - start; expect(ms).toBeLessThan(500);",
    "const took = Date.now() - t0;",
    "expect(Date.now() - t0).toBeLessThanOrEqual(1000);",
    "const t = process.hrtime.bigint();",
    'console.time("convert");',
    "expect(result.stats.processingMs).toBeLessThan(5000);",
    "expect(elapsed).toBeLessThanOrEqual(5000);",
    "expect(performance.now() - started).toBeLessThan(5_000);",
  ])("the guard catches: %s", (line) => {
    expect(wallClockLines(`const a = 1;\n    ${line}\n`)).toEqual([2]);
  });

  it("the guard leaves ratios, fixtures and marked lines alone", () => {
    const fine = [
      "expect(ratio).toBeLessThan(6);",
      "expect(report.files[0].medianMs).toBeGreaterThan(0);",
      "expect(summary.totalMs).toEqual([1000, 500]);",
      "const dir = join(tmpdir(), String(Date.now())); // clock-ok: unique folder name",
    ].join("\n");
    expect(wallClockLines(fine)).toEqual([]);
  });

  it("scalingRatio is about 4 for linear work", () => {
    const linear = (n: number) => {
      let sum = 0;
      for (let i = 0; i < n; i++) sum += i % 7;
      if (sum < 0) throw new Error("unreachable");
    };
    expect(bestRatio(() => scalingRatio(linear, 2_000_000))).toBeLessThan(8);
  });

  it("scalingRatio is far above 6 for quadratic work", () => {
    const quadratic = (n: number) => {
      let sum = 0;
      for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) sum += j % 7;
      if (sum < 0) throw new Error("unreachable");
    };
    expect(highestRatio(() => scalingRatio(quadratic, 2_000))).toBeGreaterThan(10);
  });

  // At a small size one run takes a few microseconds. Dividing by the 0.25 ms floor gave a ratio
  // under 1 for quadratic work, so a "linear" test with a size chosen too small could never fail.
  it.each([20, 50, 100])("scalingRatio is far above 6 for quadratic work at the small size %i", (n) => {
    const quadratic = (size: number) => {
      let sum = 0;
      for (let i = 0; i < size; i++) for (let j = 0; j < size; j++) sum += j % 7;
      if (sum < 0) throw new Error("unreachable");
    };
    expect(highestRatio(() => scalingRatio(quadratic, n))).toBeGreaterThan(10);
  });

  it("scalingRatioAsync is far above 6 for quadratic work at a small size", async () => {
    const quadratic = async (size: number) => {
      let sum = 0;
      for (let i = 0; i < size; i++) for (let j = 0; j < size; j++) sum += j % 7;
      if (sum < 0) throw new Error("unreachable");
    };
    expect(await highestRatioAsync(() => scalingRatioAsync(quadratic, 50))).toBeGreaterThan(10);
  });

  it("scalingRatio is about 1 for work that does not depend on the size", () => {
    const constant = (_n: number) => {
      let sum = 0;
      for (let i = 0; i < 500; i++) sum += i % 7;
      if (sum < 0) throw new Error("unreachable");
    };
    expect(bestRatio(() => scalingRatio(constant, 1_000_000), 2)).toBeLessThan(2);
  });
});

describe("prebuilt inputs", () => {
  it("builds the input for a size once and returns the same value after that", () => {
    let builds = 0;
    const input = prebuilt((n) => {
      builds++;
      return { text: "x".repeat(n) };
    });
    const first = input(1000);
    expect(input(1000)).toBe(first);
    expect(input(4000).text).toHaveLength(4000);
    expect(input(4000)).toBe(input(4000));
    expect(builds).toBe(2);
  });

  it("keeps an input that is undefined or empty without building it again", () => {
    let builds = 0;
    const input = prebuilt((_n) => {
      builds++;
      return "";
    });
    input(1);
    input(1);
    expect(builds).toBe(1);
  });
});
