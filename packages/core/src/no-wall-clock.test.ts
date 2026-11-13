// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { bestRatio, scalingRatio } from "./testing/scaling.js";

const here = dirname(fileURLToPath(import.meta.url));
// An elapsed time compared with a fixed number of milliseconds.
const WALL_CLOCK = /expect\((?:performance\.now\(\) - \w+|elapsed)\)\.toBeLessThan\(/;

describe("timing tests", () => {
  it("has no assertion on absolute milliseconds in the unit suite", () => {
    const hits: string[] = [];
    for (const file of readdirSync(here).filter((name) => name.endsWith(".test.ts"))) {
      readFileSync(join(here, file), "utf8")
        .split("\n")
        .forEach((line, index) => {
          if (WALL_CLOCK.test(line)) hits.push(`${file}:${index + 1}`);
        });
    }
    expect(hits).toEqual([]);
  });

  it("scalingRatio is about 4 for linear work", () => {
    const linear = (n: number) => {
      let sum = 0;
      for (let i = 0; i < n; i++) sum += i % 7;
      if (sum < 0) throw new Error("unreachable");
    };
    expect(bestRatio(() => scalingRatio(linear, 2_000_000))).toBeLessThan(6);
  });

  it("scalingRatio is far above 6 for quadratic work", () => {
    const quadratic = (n: number) => {
      let sum = 0;
      for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) sum += j % 7;
      if (sum < 0) throw new Error("unreachable");
    };
    expect(scalingRatio(quadratic, 2_000)).toBeGreaterThan(10);
  });
});
