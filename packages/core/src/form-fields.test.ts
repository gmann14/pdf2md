// @vitest-environment node
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { convert } from "./converter.js";
import { FORM_FONT, FORM_MARK_FONT, readWidgets, widgetItems, type FormWidget } from "./form-fields.js";
import { makePdf } from "./testing/make-pdf.js";

const corpus = resolve(dirname(fileURLToPath(import.meta.url)), "../../../test-corpus/real-pdfs");
const pdf = (name: string) => new Uint8Array(readFileSync(resolve(corpus, name)));

// Needs PRE-1 extension E5: `fields` adds an /AcroForm with one widget per entry.
const filledForm = () =>
  makePdf({
    pages: [[
      { text: "First name:", x: 72, y: 700, size: 11 },
      { text: "Agree to terms", x: 100, y: 660, size: 11 },
      { text: "Newsletter", x: 100, y: 640, size: 11 },
      { text: "Notes", x: 72, y: 600, size: 11 },
    ]],
    fields: [
      { page: 1, name: "first", rect: [150, 694, 300, 712], type: "text", value: "Jane" },
      { page: 1, name: "agree", rect: [80, 658, 92, 670], type: "checkbox", checked: true },
      { page: 1, name: "news", rect: [80, 638, 92, 650], type: "checkbox", checked: false },
      { page: 1, name: "notes", rect: [150, 594, 300, 612], type: "text" },
    ],
  });

describe("form field values (TB-23)", () => {
  it("writes a filled text field in bold at its place on the page", async () => {
    const { markdown } = await convert(filledForm());
    expect(markdown).toContain("First name: **Jane**");
  });

  it("writes checkbox states and nothing for an empty text field", async () => {
    const { markdown } = await convert(filledForm());
    expect(markdown).toMatch(/^\[x\] Agree to terms$/m);
    expect(markdown).toMatch(/^\[ \] Newsletter$/m);
    expect(markdown).toMatch(/^Notes$/m);
    expect(markdown).not.toContain("****");
  });

  it("writes the value plain when emphasis is off", async () => {
    const { markdown } = await convert(filledForm(), { emphasis: false });
    expect(markdown).toContain("First name: Jane");
    expect(markdown).not.toContain("**");
  });

  it("leaves the values out when formFields is false", async () => {
    const { markdown } = await convert(filledForm(), { formFields: false });
    expect(markdown).not.toContain("Jane");
    expect(markdown).not.toContain("[x]");
    expect(markdown).not.toContain("[ ]");
  });

  it("marks the 5 empty checkboxes on page 1 of the unfilled W-4 (runs without E5)", async () => {
    const { markdown } = await convert(pdf("government-irs-w4.pdf"), { pages: [1] });
    expect((markdown.match(/\[ \]/g) ?? []).length).toBe(5);
    expect(markdown).not.toContain("[x]");
  });
});

// --- readWidgets: hand-made annotation objects ---

const HEIGHT = 792;
const identity = (x: number, y: number): [number, number] => [x, y];
const widget = (extra: Record<string, unknown>) => ({
  subtype: "Widget",
  rect: [100, 600, 200, 620],
  ...extra,
});
const read = (...annotations: unknown[]) => readWidgets(annotations, identity, HEIGHT, 1);

describe("readWidgets", () => {
  it("reads a text field and flips its rect to top-down", () => {
    expect(read(widget({ fieldType: "Tx", fieldValue: "Jane" }))).toEqual([
      { page: 1, kind: "text", text: "Jane", rect: [100, 172, 200, 192] },
    ]);
  });

  it("joins a multi-line value on one line and skips empty or missing values", () => {
    const [multi] = read(widget({ fieldType: "Tx", fieldValue: "Line one\nLine two\r\n" }));
    expect(multi?.text).toBe("Line one Line two");
    expect(read(widget({ fieldType: "Tx", fieldValue: "" }))).toEqual([]);
    expect(read(widget({ fieldType: "Tx", fieldValue: "  \n " }))).toEqual([]);
    expect(read(widget({ fieldType: "Tx" }))).toEqual([]);
    expect(read(widget({ fieldType: "Tx", fieldValue: 42 }))).toEqual([]);
  });

  it("reads a checkbox as ticked unless it is Off, empty or missing", () => {
    const text = (fieldValue: unknown) => read(widget({ fieldType: "Btn", checkBox: true, fieldValue }))[0]?.text;
    expect(text("Yes")).toBe("[x]");
    expect(text("On")).toBe("[x]");
    expect(text("Off")).toBe("[ ]");
    expect(text("")).toBe("[ ]");
    expect(text(undefined)).toBe("[ ]");
    expect(read(widget({ fieldType: "Btn", checkBox: true, fieldValue: "Yes" }))[0]?.kind).toBe("checkbox");
  });

  it("maps a choice field through its options and joins several", () => {
    const options = [
      { exportValue: "R", displayValue: "Red" },
      { exportValue: "B", displayValue: "Blue" },
    ];
    expect(read(widget({ fieldType: "Ch", fieldValue: ["R"], options }))[0]?.text).toBe("Red");
    expect(read(widget({ fieldType: "Ch", fieldValue: ["R", "B", "G"], options }))[0]?.text).toBe("Red, Blue, G");
    expect(read(widget({ fieldType: "Ch", fieldValue: "R", options }))[0]?.text).toBe("Red");
    expect(read(widget({ fieldType: "Ch", fieldValue: [], options }))).toEqual([]);
    expect(read(widget({ fieldType: "Ch", fieldValue: ["R"] }))[0]?.text).toBe("R");
  });

  it("writes a radio button only when it states its own value", () => {
    const radio = (fieldValue: unknown, buttonValue: unknown) =>
      read(widget({ fieldType: "Btn", radioButton: true, fieldValue, buttonValue }));
    expect(radio("Opt1", "Opt1")[0]?.text).toBe("[x]");
    expect(radio("Opt2", "Opt1")[0]?.text).toBe("[ ]");
    expect(radio("Opt1", null)).toEqual([]);
    expect(radio("Opt1", undefined)).toEqual([]);
  });

  it("skips hidden widgets, password fields, push buttons and other annotations", () => {
    expect(read(widget({ fieldType: "Tx", fieldValue: "x", hidden: true }))).toEqual([]);
    expect(read(widget({ fieldType: "Tx", fieldValue: "secret", password: true }))).toEqual([]);
    expect(read(widget({ fieldType: "Btn", pushButton: true, fieldValue: "Go" }))).toEqual([]);
    expect(read({ subtype: "Link", url: "https://example.com/", rect: [0, 0, 1, 1] })).toEqual([]);
    expect(read(null, undefined, "text", 3)).toEqual([]);
  });

  it("skips a widget with a bad rect", () => {
    const bad = (rect: unknown) => read({ subtype: "Widget", fieldType: "Tx", fieldValue: "x", rect });
    expect(bad(undefined)).toEqual([]);
    expect(bad([1, 2, 3])).toEqual([]);
    expect(bad([1, 2, 3, Number.NaN])).toEqual([]);
    expect(bad([1, 2, 3, "4"])).toEqual([]);
    expect(bad([0, 0, Infinity, 5])).toEqual([]);
  });

  it("puts a rect into the frame of a page turned a quarter turn", () => {
    // Same frame as readingFrame(1, width 612, height 792): [height - y, x].
    const turned = (x: number, y: number): [number, number] => [HEIGHT - y, x];
    const out = readWidgets([widget({ fieldType: "Tx", fieldValue: "x", rect: [100, 600, 200, 620] })], turned, HEIGHT, 2);
    // Top-down corners (100, 192) and (200, 172) become (600, 100) and (620, 200).
    expect(out[0]?.rect).toEqual([600, 100, 620, 200]);
    expect(out[0]?.page).toBe(2);
  });
});

// --- widgetItems ---

const textWidget = (text: string, rect: [number, number, number, number], page = 1): FormWidget => ({
  page,
  kind: "text",
  text,
  rect,
});

describe("widgetItems", () => {
  it("places a value just right of its box, level with a label beside it", () => {
    const [item] = widgetItems([textWidget("Jane", [150, 80, 300, 98])], [], 11);
    expect(item).toMatchObject({ str: "Jane", x: 152, fontName: FORM_FONT, fontSize: 11, height: 11, page: 1, hasEOL: false });
    expect(item?.y).toBeCloseTo(98 - 0.25 * 18);
    expect(item?.width).toBeCloseTo(4 * 0.5 * 11);
  });

  it("puts a checkbox marker at the left of its box, in its own font", () => {
    const [item] = widgetItems([{ page: 1, kind: "checkbox", text: "[x]", rect: [80, 100, 92, 112] }], [], 11);
    expect(item).toMatchObject({ str: "[x]", x: 80, y: 112, fontName: FORM_MARK_FONT });
  });

  it("skips a value the page already shows inside the box, and keeps one that is elsewhere", () => {
    const shown = { str: " Jane ", x: 152, y: 95, width: 22, height: 11, page: 1 };
    const elsewhere = { str: "Joan", x: 400, y: 300, width: 22, height: 11, page: 1 };
    const widgets = [textWidget("Jane", [150, 80, 300, 98]), textWidget("Joan", [150, 80, 300, 98])];
    const items = widgetItems(widgets, [shown, elsewhere], 11);
    expect(items.map((i) => i.str)).toEqual(["Joan"]);
    // The same string on another page does not count.
    expect(widgetItems([textWidget("Jane", [150, 80, 300, 98], 2)], [shown], 11)).toHaveLength(1);
  });

  it("takes the column order of the nearest item plus one half on a multi-column page", () => {
    const left = { str: "left", x: 72, y: 100, width: 40, height: 11, page: 1, columnOrder: 3 };
    const right = { str: "right", x: 400, y: 100, width: 40, height: 11, page: 1, columnOrder: 9 };
    const [near] = widgetItems([textWidget("Jane", [410, 90, 480, 108])], [left, right], 11);
    expect(near?.columnOrder).toBe(9.5);
    const [plain] = widgetItems([textWidget("Jane", [410, 90, 480, 108])], [{ ...left, columnOrder: undefined }], 11);
    expect(plain?.columnOrder).toBeUndefined();
  });

  it("handles a thousand widgets", () => {
    const widgets = Array.from({ length: 1000 }, (_, i) => textWidget(`v${i}`, [10, i, 60, i + 10]));
    expect(widgetItems(widgets, [], 11)).toHaveLength(1000);
  });
});

// --- through convert ---

describe("form fields through convert", () => {
  it("marks the 8 empty checkboxes on page 1 of the unfilled W-9", async () => {
    const { markdown } = await convert(pdf("government-irs-w9.pdf"), { pages: [1] });
    expect((markdown.match(/\[ \]/g) ?? []).length).toBe(8);
    expect(markdown).not.toContain("[x]");
  });

  it("keeps each value on its own page", async () => {
    const data = makePdf({
      pages: [
        [{ text: "Name:", x: 72, y: 700, size: 11 }],
        [{ text: "Name:", x: 72, y: 700, size: 11 }],
      ],
      fields: [
        { page: 1, name: "a", rect: [150, 694, 300, 712], type: "text", value: "Jane" },
        { page: 2, name: "b", rect: [150, 694, 300, 712], type: "text", value: "Joan" },
      ],
    });
    const { pages } = await convert(data, { perPage: true });
    expect(pages?.[0]?.markdown).toContain("Name: **Jane**");
    expect(pages?.[0]?.markdown).not.toContain("Joan");
    expect(pages?.[1]?.markdown).toContain("Name: **Joan**");
  });

  it("writes a long value as one line, in full", async () => {
    const long = "word ".repeat(60).trim();
    const data = makePdf({
      pages: [[{ text: "Notes:", x: 72, y: 700, size: 11 }]],
      fields: [{ page: 1, name: "n", rect: [120, 694, 560, 712], type: "text", value: long }],
    });
    const { markdown } = await convert(data);
    expect(markdown).toContain(`Notes: **${long}**`);
  });

  it("reads a form with 1,000 fields", async () => {
    const fields = Array.from({ length: 1000 }, (_, i) => ({
      page: 1,
      name: `f${i}`,
      rect: [72 + (i % 10) * 50, 100 + Math.floor(i / 10) * 6, 118 + (i % 10) * 50, 105 + Math.floor(i / 10) * 6] as [number, number, number, number],
      type: "text" as const,
      value: `v${i}`,
    }));
    const { status, markdown } = await convert(makePdf({ pages: [[{ text: "Form", x: 72, y: 760, size: 11 }]], fields }));
    expect(status).toBe("success");
    expect(markdown).toContain("v999");
  });
});
