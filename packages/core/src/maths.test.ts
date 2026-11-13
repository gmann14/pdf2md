// @vitest-environment node
import { describe, expect, it } from "vitest";
import { isMathLine, orderMathItems } from "./maths.js";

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
