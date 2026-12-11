// @vitest-environment node
import { describe, expect, it } from "vitest";
import { convert } from "../converter.js";
import { getPdfjs } from "../pdf-compat.js";
import { makePdf, makeRawPdf, reportPages, type TestPdfLine } from "./make-pdf.js";

const BODY: TestPdfLine[] = [
  { text: "First line of body text", x: 72, y: 700, size: 11 },
  { text: "Second line of body text", x: 72, y: 685, size: 11 },
];

async function open(data: Uint8Array, password?: string) {
  const pdfjs = await getPdfjs();
  // PDF.js takes ownership of the buffer, so pass a copy.
  const doc = await pdfjs.getDocument({ data: data.slice(), password }).promise;
  return { pdfjs, doc };
}

async function ops(data: Uint8Array, pageNumber = 1) {
  const { pdfjs, doc } = await open(data);
  const page = await doc.getPage(pageNumber);
  const list = await page.getOperatorList();
  return { OPS: pdfjs.OPS, fnArray: list.fnArray };
}

describe("makePdf, existing behaviour", () => {
  it("still converts the report fixture to the same Markdown", async () => {
    const result = await convert(makePdf({ pages: reportPages(3) }));
    // Run this once BEFORE changing make-pdf.ts so Vitest fills the snapshot in.
    expect(result.markdown).toMatchInlineSnapshot(`
      "# Chapter 1 summary

      Body text for page 1 explains the widgets in plain words. A second line on page 1 keeps this a real paragraph of text.

      # Chapter 2 summary

      Body text for page 2 explains the widgets in plain words. A second line on page 2 keeps this a real paragraph of text.

      # Chapter 3 summary

      Body text for page 3 explains the widgets in plain words. A second line on page 3 keeps this a real paragraph of text."
    `);
  });
});

describe("makePdf, new features", () => {
  it("writes a link annotation", async () => {
    const data = makePdf({
      pages: [BODY],
      links: [{ page: 1, rect: [72, 696, 200, 711], url: "https://example.com/a?b=(c)" }],
    });
    const { doc } = await open(data);
    const annotations = await (await doc.getPage(1)).getAnnotations();
    expect(annotations).toHaveLength(1);
    expect(annotations[0].subtype).toBe("Link");
    expect(annotations[0].url).toBe("https://example.com/a?b=(c)");
    expect(annotations[0].rect).toEqual([72, 696, 200, 711]);
  });

  it("draws rules and rectangles as path operators", async () => {
    const plain = await ops(makePdf({ pages: [BODY] }));
    expect(plain.fnArray).not.toContain(plain.OPS.constructPath);
    const drawn = await ops(
      makePdf({
        pages: [BODY],
        rules: [{ page: 1, x1: 72, y1: 680, x2: 540, y2: 680 }],
        rects: [{ page: 1, x: 72, y: 600, w: 100, h: 40, fill: 0.9 }],
      }),
    );
    expect(drawn.fnArray).toContain(drawn.OPS.constructPath);
  });

  it("draws an image", async () => {
    const { OPS, fnArray } = await ops(
      makePdf({ pages: [BODY], images: [{ page: 1, x: 72, y: 400, w: 200, h: 150 }] }),
    );
    expect(fnArray).toContain(OPS.paintImageXObject);
  });

  it("writes a nested outline", async () => {
    const data = makePdf({
      pages: [BODY, BODY],
      outline: [{ title: "Chapter 1", page: 1, children: [{ title: "Section 1.1", page: 2 }] }],
    });
    const { doc } = await open(data);
    const outline = await doc.getOutline();
    expect(outline).toHaveLength(1);
    expect(outline[0].title).toBe("Chapter 1");
    expect(outline[0].items[0].title).toBe("Section 1.1");
  });

  it("sets page rotation and the crop box", async () => {
    const data = makePdf({
      pages: [BODY, BODY],
      rotate: { 1: 90 },
      cropBox: { 2: [36, 36, 576, 756] },
    });
    const { doc } = await open(data);
    expect((await doc.getPage(1)).rotate).toBe(90);
    expect((await doc.getPage(2)).view).toEqual([36, 36, 576, 756]);
  });

  it("writes document information", async () => {
    const data = makePdf({ pages: [BODY], info: { Title: "Annual (draft) report", Author: "A. Writer" } });
    const { doc } = await open(data);
    const { info } = (await doc.getMetadata()) as unknown as { info: Record<string, unknown> };
    expect(info.Title).toBe("Annual (draft) report");
    expect(info.Author).toBe("A. Writer");
  });

  it("applies rise, character spacing and word spacing to a line", async () => {
    const { OPS, fnArray } = await ops(
      makePdf({ pages: [[{ ...BODY[0], rise: 4, charSpacing: 1, wordSpacing: 3 }]] }),
    );
    expect(fnArray).toContain(OPS.setTextRise);
    expect(fnArray).toContain(OPS.setCharSpacing);
    expect(fnArray).toContain(OPS.setWordSpacing);
  });

  it("writes curly quotes, dashes and the euro sign as themselves", async () => {
    const line = "It\u2019s \u201Cquoted\u201D \u2013 caf\u00E9 \u20AC na\u00EFve \u2014 done\u2026";
    const { doc } = await open(makePdf({ pages: [[{ text: line, x: 72, y: 700 }]] }));
    const text = await (await doc.getPage(1)).getTextContent();
    expect(text.items.map((item) => ("str" in item ? item.str : "")).join("")).toBe(line);
  });

  it("refuses text that a standard font cannot write, instead of writing another character", () => {
    expect(() => makePdf({ pages: [[{ text: "arrow \u2192 here", x: 72, y: 700 }]] })).toThrow(/U\+2192/);
    expect(() => makePdf({ pages: [[{ text: "\u65E5\u672C", x: 72, y: 700 }]] })).toThrow(/U\+65E5/);
  });

  it("writes titles outside Latin-1 in the information dictionary and the outline", async () => {
    const title = "Dash \u2014 caf\u00E9 \u65E5\u672C (1)";
    const data = makePdf({ pages: [BODY], info: { Title: title }, outline: [{ title, page: 1 }] });
    const { doc } = await open(data);
    const { info } = (await doc.getMetadata()) as unknown as { info: Record<string, unknown> };
    expect(info.Title).toBe(title);
    expect((await doc.getOutline())[0].title).toBe(title);
  });

  it("refuses a page number that does not exist, instead of dropping the item", () => {
    // Pages are 1-based. A link on "page 0" used to be left out without a word.
    expect(() => makePdf({ pages: [BODY], links: [{ page: 0, rect: [72, 696, 200, 711], url: "https://example.com/" }] })).toThrow(/links.*page 0/);
    expect(() => makePdf({ pages: [BODY], rules: [{ page: 2, x1: 0, y1: 0, x2: 9, y2: 9 }] })).toThrow(/rules.*page 2/);
    expect(() => makePdf({ pages: [BODY], rotate: { 3: 90 } })).toThrow(/rotate.*page 3/);
  });

  it("keeps the text readable with every feature on one page", async () => {
    const result = await convert(
      makePdf({
        pages: [BODY],
        links: [{ page: 1, rect: [72, 696, 200, 711], url: "https://example.com/" }],
        rules: [{ page: 1, x1: 72, y1: 680, x2: 540, y2: 680 }],
        images: [{ page: 1, x: 72, y: 400, w: 200, h: 150 }],
        info: { Title: "T" },
      }),
    );
    expect(result.markdown).toContain("First line of body text");
    expect(result.markdown).toContain("Second line of body text");
  });
});

describe("makePdf, fields (PRE-1 E5)", () => {
  it("writes text and checkbox widgets that PDF.js reads back", async () => {
    const data = makePdf({
      pages: [BODY, BODY],
      fields: [
        { page: 1, name: "first", rect: [150, 694, 300, 712], type: "text", value: "Jane (J.)" },
        { page: 1, name: "empty", rect: [150, 660, 300, 678], type: "text" },
        { page: 1, name: "yes", rect: [80, 658, 92, 670], type: "checkbox", checked: true },
        { page: 1, name: "no", rect: [80, 638, 92, 650], type: "checkbox" },
        { page: 2, name: "other", rect: [150, 594, 300, 612], type: "text", value: "Second page" },
      ],
    });
    const { doc } = await open(data);
    const first = (await (await doc.getPage(1)).getAnnotations()) as Array<Record<string, unknown>>;
    expect(first).toHaveLength(4);
    const byName = Object.fromEntries(first.map((a) => [a.fieldName as string, a]));
    expect(byName.first).toMatchObject({ subtype: "Widget", fieldType: "Tx", fieldValue: "Jane (J.)", rect: [150, 694, 300, 712] });
    expect(byName.empty).toMatchObject({ fieldType: "Tx", fieldValue: "" });
    expect(byName.yes).toMatchObject({ fieldType: "Btn", checkBox: true, fieldValue: "Yes" });
    expect(byName.no).toMatchObject({ fieldType: "Btn", checkBox: true, fieldValue: "Off" });
    const second = (await (await doc.getPage(2)).getAnnotations()) as Array<Record<string, unknown>>;
    expect(second).toHaveLength(1);
    expect(second[0]).toMatchObject({ fieldName: "other", fieldValue: "Second page" });
  });

  it("keeps links and fields on one page together", async () => {
    const data = makePdf({
      pages: [BODY],
      links: [{ page: 1, rect: [72, 696, 200, 711], url: "https://example.com/" }],
      fields: [{ page: 1, name: "a", rect: [150, 594, 300, 612], type: "text", value: "x" }],
    });
    const { doc } = await open(data);
    const annotations = (await (await doc.getPage(1)).getAnnotations()) as Array<{ subtype: string }>;
    expect(annotations.map((a) => a.subtype).sort()).toEqual(["Link", "Widget"]);
  });

  it("refuses a field on a page that does not exist", () => {
    expect(() => makePdf({ pages: [BODY], fields: [{ page: 3, name: "a", rect: [0, 0, 1, 1], type: "text" }] })).toThrow(/page 3/);
  });
});

describe("makeRawPdf", () => {
  it("writes a file PDF.js can open from hand-written objects", async () => {
    const stream = "BT /F1 12 Tf 72 700 Td (Raw page) Tj ET";
    const data = makeRawPdf([
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
      `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
      "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
    ]);
    const { doc } = await open(data);
    expect(doc.numPages).toBe(1);
    const text = await (await doc.getPage(1)).getTextContent();
    expect(text.items.map((item) => ("str" in item ? item.str : "")).join("")).toContain("Raw page");
  });
});

describe("makePdf with a password", () => {
  it("cannot be opened without the password and can with it", async () => {
    const data = makePdf({ pages: [BODY], password: "s3cret" });
    await expect(open(data)).rejects.toMatchObject({ name: "PasswordException" });
    const { doc } = await open(data, "s3cret");
    const text = await (await doc.getPage(1)).getTextContent();
    expect(text.items.map((item) => ("str" in item ? item.str : "")).join("")).toContain("First line");
  });
});
