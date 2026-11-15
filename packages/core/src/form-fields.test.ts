// @vitest-environment node
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { convert } from "./converter.js";
import { FORM_FONT, FORM_MARK_FONT, readWidgets, widgetItems, type FormWidget } from "./form-fields.js";
import { makePdf, type TestPdfField, type TestPdfLine } from "./testing/make-pdf.js";
import { bestRatio, scalingRatio } from "./testing/scaling.js";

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

// --- review fixes ---

describe("form fields: review fixes", () => {
  it("never makes a heading of a value on a line of its own", async () => {
    const body = (y: number): TestPdfLine => ({ text: "This is an ordinary sentence of body text for the form page.", x: 72, y, size: 11 });
    const data = makePdf({
      pages: [[
        body(740), body(726),
        { text: "Last name", x: 72, y: 700, size: 11 },
        { text: "Address", x: 72, y: 640, size: 11 },
        { text: "Initial and surname", x: 72, y: 580, size: 11 },
        body(520), body(506),
        // A numbered option behind its box, and a label in capitals before its value.
        { text: "1 Single", x: 96, y: 460, size: 11 },
        { text: "COUNTRY", x: 72, y: 400, size: 11 },
        body(340), body(326),
      ]],
      fields: [
        { page: 1, name: "a", rect: [72, 670, 300, 688], type: "text", value: "SMITH" },
        { page: 1, name: "b", rect: [72, 610, 300, 628], type: "text", value: "1040 Main Street" },
        { page: 1, name: "c", rect: [72, 550, 300, 568], type: "text", value: "A. Smith" },
        { page: 1, name: "d", rect: [80, 458, 90, 468], type: "checkbox", checked: true },
        { page: 1, name: "e", rect: [140, 394, 300, 412], type: "text", value: "FRANCE" },
      ],
    });
    const { markdown } = await convert(data);
    expect(markdown).not.toMatch(/^#/m);
    expect(markdown).toMatch(/^SMITH$/m);
    expect(markdown).toMatch(/^1040 Main Street$/m);
    expect(markdown).toMatch(/^A\. Smith$/m);
    expect(markdown).toMatch(/^\[x\] 1 Single$/m);
    expect(markdown).toMatch(/^COUNTRY \*\*FRANCE\*\*$/m);
  });

  it("keeps a word break between a marker or value and the text that touches it", async () => {
    const data = makePdf({
      pages: [[
        // A 10 pt box with its label 4 pt after it: the marker is drawn wider than the box.
        { text: "Agree to terms", x: 94, y: 660, size: 11 },
        { text: "Age", x: 72, y: 620, size: 11 },
        { text: "years", x: 111, y: 620, size: 11 },
        { text: "This is an ordinary sentence of body text for the form page.", x: 72, y: 560, size: 11 },
      ]],
      fields: [
        { page: 1, name: "agree", rect: [80, 658, 90, 668], type: "checkbox", checked: true },
        { page: 1, name: "age", rect: [91, 614, 110, 632], type: "text", value: "42" },
      ],
    });
    const { markdown } = await convert(data);
    expect(markdown).toMatch(/^\[x\] Agree to terms$/m);
    expect(markdown).toMatch(/^Age 42 years$/m);
  });

  it("skips a widget whose box has no area: nothing of it shows on the page", async () => {
    const zero = (rect: number[]) => read({ subtype: "Widget", fieldType: "Tx", fieldValue: "x", rect });
    expect(zero([0, 0, 0, 0])).toEqual([]);
    expect(zero([150, 654, 150, 672])).toEqual([]);
    expect(zero([150, 654, 300, 654])).toEqual([]);
    expect(read({ subtype: "Widget", checkBox: true, fieldValue: "Yes", rect: [0, 0, 0, 0] })).toEqual([]);
    const data = makePdf({
      pages: [[{ text: "Name:", x: 72, y: 700, size: 11 }, { text: "Footer text of the page.", x: 72, y: 40, size: 11 }]],
      fields: [
        { page: 1, name: "shown", rect: [150, 694, 300, 712], type: "text", value: "Jane" },
        { page: 1, name: "id", rect: [0, 0, 0, 0], type: "text", value: "INTERNAL-ID-77" },
        { page: 1, name: "flag", rect: [0, 0, 0, 0], type: "checkbox", checked: true },
      ],
    });
    const { markdown } = await convert(data);
    expect(markdown).toContain("Name: **Jane**");
    expect(markdown).not.toContain("INTERNAL-ID-77");
    expect(markdown).not.toContain("[x]");
  });

  it("skips a value the page shows in several items, and keeps one the items do not spell", () => {
    const item = (str: string, x: number, y: number) => ({ str, x, y, width: str.length * 5, height: 11, page: 1 });
    const box: [number, number, number, number] = [150, 80, 300, 112];
    // One line in two items.
    expect(widgetItems([textWidget("Jane Smith", box)], [item("Jane", 152, 95), item("Smith", 200, 95)], 11)).toEqual([]);
    // Two lines; the value has a line break turned into a space.
    expect(widgetItems([textWidget("Line one Line two", box)], [item("Line two", 152, 108), item("Line one", 152, 94)], 11)).toEqual([]);
    // Spacing differs.
    expect(widgetItems([textWidget("Jane  Smith", box)], [item("Jane Smith", 152, 95)], 11)).toEqual([]);
    // A caption in the box beside the value.
    expect(widgetItems([textWidget("Smith", box)], [item("Last name", 152, 90), item("Smith", 152, 106)], 11)).toEqual([]);
    // The items say something else.
    expect(widgetItems([textWidget("Jane Smith", box)], [item("Jane", 152, 95), item("Jones", 200, 95)], 11)).toHaveLength(1);
    expect(widgetItems([textWidget("Jane Smith", box)], [item("Jane", 152, 95), item("Smith", 200, 300)], 11)).toHaveLength(1);
  });

  it("writes a value once when the page text shows it in two lines", async () => {
    const data = makePdf({
      pages: [[
        { text: "Notes:", x: 72, y: 700, size: 11 },
        { text: "Line one", x: 153, y: 700, size: 11 },
        { text: "Line two", x: 153, y: 686, size: 11 },
      ]],
      fields: [{ page: 1, name: "n", rect: [150, 680, 300, 712], type: "text", value: "Line one\nLine two" }],
    });
    const { markdown } = await convert(data);
    expect(markdown.match(/Line one/g)).toHaveLength(1);
    expect(markdown.match(/Line two/g)).toHaveLength(1);
  });

  it("sorts a marker before the label to its right and a value after the label to its left", () => {
    const label = { str: "Agree to terms", x: 94, y: 110, width: 70, height: 11, page: 1, columnOrder: 7 };
    const far = { str: "Other column", x: 330, y: 110, width: 200, height: 11, page: 1, columnOrder: 40 };
    const [mark] = widgetItems([{ page: 1, kind: "checkbox", text: "[x]", rect: [80, 100, 90, 112] }], [label, far], 11);
    expect(mark?.columnOrder).toBe(6.5);
    const name = { str: "Name:", x: 330, y: 110, width: 30, height: 11, page: 1, columnOrder: 40 };
    const above = { str: "A full line of the right column, above.", x: 330, y: 96, width: 210, height: 11, page: 1, columnOrder: 39 };
    const [value] = widgetItems([textWidget("Jane", [365, 98, 540, 114])], [label, above, name], 11);
    expect(value?.columnOrder).toBe(40.5);
  });

  it("keeps markers and values with their labels on a two-column page", async () => {
    const lines: TestPdfLine[] = [];
    const fields: TestPdfField[] = [];
    for (let i = 0; i < 30; i++) {
      const y = 740 - i * 14;
      if (i >= 10 && i < 14) {
        lines.push({ text: `Left option ${i}`, x: 88, y, size: 10 });
        fields.push({ page: 1, name: `l${i}`, rect: [72, y - 2, 82, y + 8], type: "checkbox", checked: i % 2 === 0 });
      } else {
        lines.push({ text: `Left column prose line ${i} runs on for a while yes`, x: 72, y, size: 10 });
      }
      if (i >= 20 && i < 23) {
        lines.push({ text: `Right field ${i}:`, x: 330, y, size: 10 });
        fields.push({ page: 1, name: `r${i}`, rect: [400, y - 4, 540, y + 10], type: "text", value: `val${i}` });
      } else {
        lines.push({ text: `Right column prose line ${i} runs on for a while ok`, x: 330, y, size: 10 });
      }
    }
    const { markdown } = await convert(makePdf({ pages: [lines], fields }));
    // Each marker opens the line of its own label, in the left column.
    expect(markdown).toMatch(/^\[x\] Left option 10$/m);
    expect(markdown).toMatch(/^\[ \] Left option 11$/m);
    expect(markdown).toMatch(/^\[x\] Left option 12$/m);
    expect(markdown).toMatch(/^\[ \] Left option 13 Left column prose line 14/m);
    expect(markdown).not.toMatch(/Left option \d+ \[/);
    expect(markdown).toContain("Right field 20: **val20** Right field 21: **val21** Right field 22: **val22** Right column prose line 23");
  });

  it("places thousands of widgets on a multi-column page in near linear time", () => {
    const work = (n: number) => {
      const existing = Array.from({ length: n }, (_, i) => ({
        str: "same", x: (i % 10) * 60, y: Math.floor(i / 10) * 14, width: 20, height: 10, page: 1, columnOrder: i,
      }));
      const widgets: FormWidget[] = Array.from({ length: n }, (_, i) =>
        textWidget("same", [(i % 10) * 60 + 24, Math.floor(i / 10) * 14 - 10, (i % 10) * 60 + 56, Math.floor(i / 10) * 14 + 2]));
      expect(widgetItems(widgets, existing, 10)).toHaveLength(n);
    };
    expect(bestRatio(() => scalingRatio(work, 2000, 3))).toBeLessThan(6);
  });
});
