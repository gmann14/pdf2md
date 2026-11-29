// @vitest-environment node
import { describe, expect, it } from "vitest";
import { convert } from "./converter.js";
import { makePdf, type TestPdfLine } from "./testing/make-pdf.js";

// WinAnsi bytes: bullet, en dash, em dash (see the note in list-markers.test.ts).
const B = "\x95";
const EN = "\x96";
const EM = "\x97";
const line = (text: string, y: number): TestPdfLine => ({ text, x: 72, y });
const md = async (lines: TestPdfLine[]) => (await convert(makePdf({ pages: [lines] }))).markdown;

describe("dashes and minus signs are not always bullets (LC-3)", () => {
  it("does not make a bullet of a minus sign or of a dash with no space after it", async () => {
    const out = await md([
      line("-5.2% was the change in revenue for the quarter against last year.", 700),
      line(`${EM}said John, who had been waiting at the door for an hour or more.`, 670),
      line(`${EN}40 degrees is where the two temperature scales meet each other.`, 640),
      line("-x is the negation of x in most programming languages we use.", 610),
    ]);
    expect(out).toContain("-5.2% was the change in revenue");
    expect(out).toContain("\u2014said John, who had been waiting");
    expect(out).toContain("\u201340 degrees is where");
    expect(out).toContain("-x is the negation of x");
    expect(out).not.toMatch(/^- /m);
  });

  it("does not make a list item of a negative number on a line of its own", async () => {
    const out = await md([
      line("The adjustments for the two quarters are shown below as printed.", 730),
      line("-3.5%", 700),
      line("Both figures are negative, which is why the total fell this year.", 670),
    ]);
    expect(out).toContain("-3.5%");
    expect(out).not.toContain("- 3.5%");
  });

  it("makes a list item of a star followed by a space", async () => {
    const out = await md([
      line("* A starred bullet item that should become a normal bullet in the output.", 700),
      line("* A second starred item, so that the two of them make a list.", 670),
    ]);
    expect(out).toContain("- A starred bullet item");
    expect(out).toContain("- A second starred item");
  });

  it("keeps real bullets (already correct)", async () => {
    const out = await md([
      line("- A real bullet item that should stay a bullet in the output.", 700),
      line(`${B}No space after the bullet glyph in this particular item.`, 670),
      line(`${EN} An en dash with a space after it is a common bullet in reports.`, 640),
      line("*Terms and conditions apply to every offer in this leaflet.", 610),
    ]);
    expect(out).toContain("- A real bullet item that should stay");
    expect(out).toContain("- No space after the bullet glyph");
    expect(out).toContain("- An en dash with a space after it");
    expect(out).toContain("*Terms and conditions apply");
  });
});
