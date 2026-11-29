// @vitest-environment node

import { describe, expect, it } from "vitest";
import { convert } from "./converter.js";
import { classifyPage, countCharacters, formatPageRanges } from "./page-status.js";
import { makePdf, reportPages } from "./testing/make-pdf.js";
import { type3Pdf } from "./testing/type3-pdf.js";

// Only the part of AP-13 that TX-2 to TX-4 use: the `garbled` status, the
// `pageStatus` field and the `garbled_text` warning. Scanned, mixed and empty
// pages are not detected yet, so those statuses never come out of `classifyPage`.

describe("classifyPage, garbled rule (AP-13)", () => {
  it.each([
    [{ charCount: 100, badShare: 0.5 }, "garbled"],
    [{ charCount: 20, badShare: 0.3 }, "garbled"],
    [{ charCount: 500, badShare: 0.29 }, "text"],
    [{ charCount: 100, badShare: 0 }, "text"],
    // Too few characters to judge.
    [{ charCount: 19, badShare: 0.9 }, "text"],
    [{ charCount: 0, badShare: 0 }, "text"],
  ] as const)("%j is %s", (facts, status) => {
    expect(classifyPage(facts)).toBe(status);
  });
});

describe("countCharacters", () => {
  it("counts non-white-space characters and the unreadable ones", () => {
    expect(countCharacters("")).toEqual({ charCount: 0, badCharCount: 0 });
    expect(countCharacters("a b\tc\n")).toEqual({ charCount: 3, badCharCount: 0 });
    // U+FFFD, a private-use character and a control code are unreadable; U+0009 is white space.
    expect(countCharacters("a\uFFFD\uE000\u0001\u0009b")).toEqual({ charCount: 5, badCharCount: 3 });
  });
});

describe("formatPageRanges", () => {
  it("collapses runs and keeps the rest", () => {
    expect(formatPageRanges([2, 3, 4, 9])).toBe("2-4, 9");
    expect(formatPageRanges([5])).toBe("5");
    expect(formatPageRanges([2, 3])).toBe("2-3");
    expect(formatPageRanges([])).toBe("");
  });

  it("sorts and drops duplicates", () => {
    expect(formatPageRanges([9, 2, 3, 3, 4])).toBe("2-4, 9");
  });
});

describe("garbled pages in convert (AP-13)", () => {
  // Codes 1 and 2 have glyph names (g1, g2) that say nothing. A page of them has
  // no readable text: 40 characters, all lost.
  const garbled = () => type3Pdf({ 1: "g1", 2: "g2" }, "\\001\\002".repeat(20));

  it("marks the page garbled, warns and returns a partial result", async () => {
    const result = await convert(garbled());

    expect(result.status).toBe("partial");
    const warning = result.messages.find((m) => m.code === "garbled_text");
    expect(warning?.severity).toBe("warning");
    expect(warning?.message).toMatch(/Page 1 uses a font with no usable character map/);
    expect(warning?.message).toMatch(/OCR/);
    expect(result.pageStatus).toEqual([{ pageNumber: 1, status: "garbled", charCount: 40 }]);
  });

  it("leaves pageStatus out when every page is readable", async () => {
    const result = await convert(makePdf({ pages: reportPages(2) }));
    expect(result.pageStatus).toBeUndefined();
    expect(result.messages.some((m) => m.code === "garbled_text")).toBe(false);
  });
});
