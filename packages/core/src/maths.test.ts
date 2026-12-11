// @vitest-environment node
import { describe, expect, it } from "vitest";
import { isMathLine, orderMathItems, type MathItem } from "./maths.js";
import { bestRatio, prebuilt, scalingRatio } from "./testing/scaling.js";

describe("isMathLine: is one visual line a formula rather than prose", () => {
  it.each([
    "a + b = c",
    "f(x) = a + b",
    "- c + d",
    "· b = c",
    "2 X = Y + 1",
    "SIN X = Y",
    "x =",
    "a + b",
    "x = a + b c + d (2)",
    "∑ θi xi = θ x",
  ])("%j is maths", (text) => {
    expect(isMathLine(text)).toBe(true);
  });

  it.each([
    "",
    "(1)",
    "Hello world",
    "2 Introduction",
    "- first item of a real list",
    "Set x = 3 in the config file and run the tool again.",
    "Results were 5 - 7 percent higher than last year.",
  ])("%j is not maths", (text) => {
    expect(isMathLine(text)).toBe(false);
  });
});

// Added while tuning on the RF-1 corpus: lines that look like maths but are table cells, labels or code.
describe("isMathLine: lines the corpus showed to be something else", () => {
  it.each([
    "GNMT + RL [38] 24.6 39.92",
    "+ Difference",
    "+ BiLSTM 82.1 84.1",
    "S = S corporation.",
    "$0 - $10,000 -",
    "5 (85th - 100th)",
    "14.1 Setup - IDE",
    "attractiveness_score = 0",
    "See https://example.com/page?id=5",
    "a non-layout context (i.e. m = 0 ).",
  ])("%j is not maths", (text) => {
    expect(isMathLine(text)).toBe(false);
  });

  it.each(["x + a/x", "Spades 7 → 3", "θ := θ + α"])("%j is maths", (text) => {
    expect(isMathLine(text)).toBe(true);
  });
});

describe("orderMathItems: only stacks move", () => {
  const item = (str: string, x: number, y: number, width = 20) => ({ str, x, y, width, fontSize: 11 });

  it("keeps the order when there is no stack", () => {
    const items = [item("x", 10, 100), item("=", 40, 100), item("2", 60, 100.5), item("y", 80, 106)];
    expect(orderMathItems(items)).toEqual(items);
  });

  it("moves a numerator and its denominator, with touching pieces kept together, to their place on the baseline", () => {
    const top = item("QK", 56, 80, 16);
    const bar = item("√", 58, 90, 8);
    const denominator = [item("d", 66, 98, 5), item("k", 72, 99.5, 4)];
    const close = item(")", 80, 90, 4);
    const ordered = orderMathItems([top, item("(", 20, 90, 4), bar, close, ...denominator]);
    expect(ordered.map((i) => i.str)).toEqual(["(", "QK", "d", "k", "√", ")"]);
  });
});

describe("orderMathItems: fractions side by side", () => {
  const item = (str: string, x: number, y: number, width = 8) => ({ str, x, y, width, fontSize: 11 });

  it("keeps two fractions in reading order when something follows them on the baseline", () => {
    const items = [
      item("x", 0, 100),
      item("=", 12, 100),
      item("a", 30, 94),
      item("b", 30, 106),
      item("c", 50, 94),
      item("d", 50, 106),
      item("(2)", 100, 100, 14),
    ];
    expect(orderMathItems(items).map((i) => i.str)).toEqual(["x", "=", "a", "b", "c", "d", "(2)"]);
  });

  it("keeps two fractions in reading order at the end of the line", () => {
    const items = [item("x", 0, 100), item("=", 12, 100), item("a", 30, 94), item("b", 30, 106), item("c", 50, 94), item("d", 50, 106)];
    expect(orderMathItems(items).map((i) => i.str)).toEqual(["x", "=", "a", "b", "c", "d"]);
  });

  it("takes near-linear time on a row of many fractions", () => {
    const fractions = (n: number): MathItem[] => {
      const items: MathItem[] = [];
      for (let i = 0; i < n; i++) items.push({ str: "a", x: i * 30, y: 100, width: 6, fontSize: 10 });
      for (let i = 0; i < n; i++) items.push({ str: "+", x: i * 30 + 12, y: 106, width: 6, fontSize: 10 });
      for (let i = 0; i < n; i++) items.push({ str: "b", x: i * 30, y: 112, width: 6, fontSize: 10 });
      return items;
    };
    expect(orderMathItems(fractions(4)).map((i) => i.str).join("")).toBe("ab+ab+ab+ab+");
    expect(bestRatio(() => scalingRatio((n) => void orderMathItems(fractions(n)), 1_000, 3))).toBeLessThan(8);
  });
});

describe("isMathLine: long tokens", () => {
  it("takes linear time on one long run of letters", () => {
    const line = prebuilt((n) => `= ${"a".repeat(n)}!`);
    const ratio = bestRatio(() => scalingRatio((n) => void isMathLine(line(n)), 4_000, 3));
    expect(ratio).toBeLessThan(8);
  });

  it.each(["x = abc/d", "x = /usr", "x = abcd_e"])("still reads the path or identifier in %j as text", (text) => {
    expect(isMathLine(text)).toBe(false);
  });
});
