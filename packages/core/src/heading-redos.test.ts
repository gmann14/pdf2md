// @vitest-environment node

import { describe, expect, it } from "vitest";
import { convert } from "./converter.js";
import { makePdf, type TestPdfLine } from "./testing/make-pdf.js";
import { scalingRatioAsync } from "./testing/scaling.js";

const BODY = [
  "Approximately 48.8 million Medicare beneficiaries were enrolled in the",
  "prescription drug benefit program in 2021, and their claims were used",
  "to describe how often topical antifungal drugs were prescribed by each",
  "type of clinician, how much the prescriptions cost, and where they were",
  "written. Prescribers were grouped by specialty and by region of the",
];

function body(top: number, x = 72): TestPdfLine[] {
  return BODY.map((text, i) => ({ text, x, y: top - i * 13, size: 11, font: "Times-Roman" }));
}

/** A title, a paragraph, the line under test, a paragraph. */
function page(text: string, font = "Times-Roman"): TestPdfLine[] {
  return [
    { text: "Annual Summary", x: 72, y: 760, size: 18, font: "Helvetica-Bold" },
    ...body(730),
    { text, x: 72, y: 650, size: 11, font },
    ...body(620),
  ];
}

describe("section-number matching", () => {
  // A run of digits after "3." made the section-number regex try every way of
  // splitting the digits: 30 digits took about 10 seconds, each extra digit
  // doubled it, and timeoutMs cannot interrupt a regex.
  it("classifies a line with a long run of digits after a section number in well under a second", async () => {
    // Time the conversion with 7 digits and with 28 digits. Linear work gives a ratio near 4;
    // the old pattern doubled the time with every digit, so 28 digits took seconds.
    const run = async (digits: number) => {
      const result = await convert(makePdf({ pages: [page(`3.${"1".repeat(digits)} is the value used`)] }));
      expect(result.status).toBe("success");
    };
    await run(7); // warm up PDF.js and the code paths
    let best = Infinity;
    for (let attempt = 0; attempt < 3 && best >= 6; attempt++) best = Math.min(best, await scalingRatioAsync(run, 7));
    expect(best).toBeLessThan(6);
  }, 60_000);

  it("still reads dotted section numbers as headings", async () => {
    for (const text of ["3.2 Attention", "3.2.1 Scaled Dot-Product Attention", "2.1. Related Work"]) {
      const result = await convert(makePdf({ pages: [page(text, "Times-Bold")] }));
      const headings = result.markdown.split("\n").filter((line) => line.startsWith("#"));
      expect(headings.map((h) => h.replace(/^#+ /, ""))).toEqual(["Annual Summary", text]);
    }
  });
});
