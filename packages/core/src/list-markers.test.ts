// @vitest-environment node
import { describe, expect, it } from "vitest";
import { convert } from "./converter.js";
import { makePdf, type TestPdfLine } from "./testing/make-pdf.js";

// makePdf writes Latin-1 bytes with WinAnsiEncoding, so the bullet is byte 0x95.
// "\u2022" would be written as the wrong byte.
const B = "\x95";
/** One line of Helvetica 11pt at the left margin. Lines 30pt apart are separate blocks. */
const line = (text: string, y: number): TestPdfLine => ({ text, x: 72, y });
const md = async (lines: TestPdfLine[]) => (await convert(makePdf({ pages: [lines] }))).markdown;

describe("list markers are removed once and labels are kept (LC-2)", () => {
  it("removes only the bullet from a bulleted line", async () => {
    const out = await md([
      line(`${B} A. Smith is the lead author of the report and wrote chapter one.`, 700),
      line(`${B} 1. First do this step before you move on to the next one.`, 670),
    ]);
    expect(out).toContain("- A. Smith is the lead author of the report");
    // The number is text here, so its full stop is escaped: "- 1. First" would be a list inside a list.
    expect(out).toContain("- 1\\. First do this step");
  });

  it("keeps a lettered label as text", async () => {
    const out = await md([
      line("a) first option, which is the cheapest of the three on offer.", 700),
      line("b) second option, which costs more but lasts much longer.", 670),
    ]);
    expect(out).toContain("- a) first option, which is the cheapest");
    expect(out).toContain("- b) second option, which costs more");
  });

  it("does not read a person's initials as a list marker", async () => {
    const out = await md([line("J. K. Rowling wrote the books that the films were later based on.", 700)]);
    expect(out).toBe("J. K. Rowling wrote the books that the films were later based on.");
  });

  it("keeps the bracket of a numbered item written 12)", async () => {
    const out = await md([
      line("11) the eleventh step, which is a short one with no surprises.", 700),
      line("12) the twelfth step, which uses a bracket after the number.", 670),
    ]);
    expect(out).toContain("11) the eleventh step");
    expect(out).toContain("12) the twelfth step");
  });

  it("still keeps a bracketed reference label (already correct)", async () => {
    const out = await md([
      line("[1] W. Dai, b-money, published online in 1998 and widely cited since.", 700),
      line("[2] H. Massias and others, a secure timestamping service design.", 670),
    ]);
    expect(out).toContain("- [1] W. Dai, b-money");
    expect(out).toContain("- [2] H. Massias");
  });
});
