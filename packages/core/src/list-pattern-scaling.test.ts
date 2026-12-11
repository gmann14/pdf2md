// @vitest-environment node
import { describe, expect, it } from "vitest";
import { matchListMarker } from "./converter.js";
import { bestRatio, prebuilt, scalingRatio } from "./testing/scaling.js";

describe("list marker patterns stay linear (LC-3)", () => {
  // A long run of spaces after a dash made the old lookahead retry itself at
  // every backtrack step: the time grew with the square of the run.
  it.each([
    ["a dash, spaces, then a dash", (n: number) => `- ${" ".repeat(n)}-`],
    ["a star, spaces, then a star", (n: number) => `* ${" ".repeat(n)}*`],
    ["a dash and spaces only", (n: number) => `- ${" ".repeat(n)}`],
    ["a number and spaces", (n: number) => `12. ${" ".repeat(n)}x`],
    ["a letter label and spaces", (n: number) => `a) ${" ".repeat(n)}x`],
    ["a bullet glyph and spaces", (n: number) => `•${" ".repeat(n)}x`],
  ])("takes linear time on %s", (_name, make) => {
    // Linear work gives a ratio near 4 for 4x the input; quadratic work gives near 16.
    const input = prebuilt(make);
    const ratio = bestRatio(() => scalingRatio((n) => void matchListMarker(input(n)), 20_000));
    expect(ratio).toBeLessThan(8);
  });

  it("still rejects a dash followed by another dash or star, however many spaces lie between", () => {
    expect(matchListMarker("- - comment")).toBeNull();
    expect(matchListMarker("-    - comment")).toBeNull();
    expect(matchListMarker("* * *")).toBeNull();
    expect(matchListMarker("- *Term* text")?.kind).toBe("bullet");
    expect(matchListMarker("-   text")?.kind).toBe("bullet");
  });
});
