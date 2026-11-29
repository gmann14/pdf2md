// @vitest-environment node
import { describe, expect, it } from "vitest";
import { convert } from "./converter.js";
import { readWidgetRects, readWidgets } from "./form-fields.js";
import { makePdf, type TestPdfLine } from "./testing/make-pdf.js";

/** Every checkbox marker in the output, ticked or not. */
const markers = (markdown: string): string[] => markdown.match(/\[[ x]\]/g) ?? [];

const sameFrame = (x: number, y: number): [number, number] => [x, y];

describe("fill-in fields and drawn forms together (TB-23 with TB-24)", () => {
  // Two squares are drawn. A real checkbox field lies on the first one; the
  // second is only drawn.
  const widgetOnSquare = (checked: boolean) =>
    makePdf({
      pages: [[
        { text: "Agree to terms", x: 100, y: 660, size: 11 },
        { text: "Send the newsletter", x: 100, y: 640, size: 11 },
      ]],
      rects: [
        { page: 1, x: 80, y: 658, w: 10, h: 10, fill: false },
        { page: 1, x: 80, y: 638, w: 10, h: 10, fill: false },
      ],
      fields: [{ page: 1, name: "agree", rect: [80, 658, 90, 668], type: "checkbox", checked }],
    });

  it("writes one marker for a checkbox field drawn over a square, with the field's state", async () => {
    const { markdown } = await convert(widgetOnSquare(true));
    expect(markdown).toMatch(/\[x\] Agree to terms/);
    expect(markdown.match(/Agree to terms/g)).toHaveLength(1);
    // The square with no field is still read from the drawing.
    expect(markdown).toMatch(/^- \[ \] Send the newsletter$/m);
    expect(markers(markdown)).toEqual(["[x]", "[ ]"]);
  });

  it("writes one marker when that field is not ticked", async () => {
    const { markdown } = await convert(widgetOnSquare(false));
    expect(markdown).toMatch(/\[ \] Agree to terms/);
    expect(markers(markdown)).toEqual(["[ ]", "[ ]"]);
  });

  it("does not read the square of a field as a drawn checkbox when formFields is false", async () => {
    // The drawing cannot say whether the field is ticked, so nothing is written for it.
    const { markdown } = await convert(widgetOnSquare(true), { formFields: false });
    expect(markdown).toContain("Agree to terms");
    expect(markdown).not.toMatch(/\[[ x]\] Agree to terms/);
    expect(markers(markdown)).toEqual(["[ ]"]);
  });

  it("does not read the square box of an empty text field as a checkbox", async () => {
    const { markdown } = await convert(makePdf({
      pages: [[{ text: "Initial here", x: 100, y: 660, size: 11 }]],
      rects: [{ page: 1, x: 80, y: 658, w: 10, h: 10, fill: false }],
      fields: [{ page: 1, name: "initial", rect: [80, 658, 90, 668], type: "text" }],
    }));
    expect(markdown).toContain("Initial here");
    expect(markers(markdown)).toEqual([]);
  });

  it("writes a value once when it is drawn in a form box and also held in a field", async () => {
    const caption = (text: string, x: number, y: number): TestPdfLine => ({ text, x: x + 3, y, size: 6 });
    const answer = (text: string, x: number, y: number): TestPdfLine =>
      ({ text, x: x + 3, y, size: 10, font: "Helvetica-Bold" });
    const { markdown } = await convert(makePdf({
      pages: [[
        { text: "Form 1040 Return", x: 72, y: 760, size: 14 },
        caption("Your first name and initial", 72, 722), caption("Last name", 250, 722), caption("Social security number", 430, 722),
        answer("John E.", 72, 708), answer("Michaels", 250, 708), answer("011 00 2222", 430, 708),
        caption("Home address", 72, 692), caption("City", 250, 692), caption("Apt. no.", 430, 692),
        answer("1040 Main Street", 72, 678), answer("Hometown", 250, 678),
      ]],
      rules: [
        ...[730, 700, 670].map((y) => ({ page: 1, x1: 72, y1: y, x2: 540, y2: y })),
        ...[72, 250, 430, 540].map((x) => ({ page: 1, x1: x, y1: 670, x2: x, y2: 730 })),
      ],
      fields: [
        { page: 1, name: "first", rect: [72, 700, 250, 716], type: "text", value: "John E." },
        { page: 1, name: "last", rect: [250, 700, 430, 716], type: "text", value: "Michaels" },
        { page: 1, name: "city", rect: [250, 670, 430, 686], type: "text", value: "Hometown" },
      ],
    }));
    expect(markdown).toMatch(/^Your first name and initial: John E\.$/m);
    expect(markdown).toMatch(/^Last name: Michaels$/m);
    expect(markdown).toMatch(/^City: Hometown$/m);
    expect(markdown.match(/John E\./g)).toHaveLength(1);
    expect(markdown.match(/Michaels/g)).toHaveLength(1);
    expect(markdown.match(/Hometown/g)).toHaveLength(1);
  });

  it("writes a value once when it is the drawn label of a checkbox and also held in a field", async () => {
    const { markdown } = await convert(makePdf({
      pages: [[
        { text: "Filing status", x: 72, y: 680, size: 11 },
        { text: "Married filing jointly", x: 96, y: 660, size: 10 },
      ]],
      rects: [{ page: 1, x: 80, y: 657, w: 8, h: 8, fill: false }],
      fields: [{ page: 1, name: "status", rect: [94, 655, 220, 669], type: "text", value: "Married filing jointly" }],
    }));
    expect(markdown).toMatch(/^- \[ \] Married filing jointly$/m);
    expect(markdown.match(/Married filing jointly/g)).toHaveLength(1);
  });
});

describe("readWidgetRects", () => {
  const widget = (extra: Record<string, unknown>) => ({ subtype: "Widget", rect: [10, 20, 30, 40], ...extra });

  it("gives the box of every widget, also the ones that write nothing", () => {
    const annotations = [
      widget({ fieldType: "Tx", fieldValue: "" }),
      widget({ fieldType: "Tx", fieldValue: "Jane", hidden: true }),
      widget({ pushButton: true }),
      widget({ checkBox: true, fieldValue: "Off" }),
    ];
    expect(readWidgets(annotations, sameFrame, 100, 1)).toHaveLength(1);
    const rects = readWidgetRects(annotations, sameFrame, 100);
    expect(rects).toHaveLength(4);
    // Top-down, like the rects of `readWidgets`.
    expect(rects[0]).toEqual([10, 60, 30, 80]);
  });

  it("skips other annotations, bad rects and bad input", () => {
    expect(readWidgetRects([{ subtype: "Link", rect: [10, 20, 30, 40] }], sameFrame, 100)).toEqual([]);
    expect(readWidgetRects([widget({ rect: [10, 20, 30] }), widget({ rect: [10, 20, 30, Number.NaN] })], sameFrame, 100)).toEqual([]);
    expect(readWidgetRects([null, "x", 3, {}], sameFrame, 100)).toEqual([]);
    expect(readWidgetRects([], sameFrame, 100)).toEqual([]);
  });
});
