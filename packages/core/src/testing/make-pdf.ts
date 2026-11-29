/**
 * Test-only builder for small, valid PDFs (Helvetica text, one content stream
 * per page), so tests can make a 300-page or 20 MB PDF without committing one.
 * Not part of the published package (excluded in tsconfig.json and build-cjs).
 *
 * Options (`TestPdfOptions`); positions are PDF points, origin bottom left, pages 1-based:
 * - `pages`        lines of text per page (see `TestPdfLine`)
 * - `paddingBytes` extra unreferenced stream bytes, to make a large file
 * - `brokenPages`  pages whose page object is not a dictionary (a "partial" result)
 * - `links`        URI link annotations: `{ page, rect, url }`
 * - `rules`        straight lines drawn before the text: `{ page, x1, y1, x2, y2, width? }`
 * - `rects`        boxes drawn before the text: `{ page, x, y, w, h, fill? }` (`fill: false` = outline only)
 * - `images`       a 1 by 1 grey image stretched to `{ page, x, y, w, h }`
 * - `outline`      bookmarks: `{ title, page, children? }[]`
 * - `rotate`       `/Rotate` per page: `{ 1: 90 }`
 * - `cropBox`      `/CropBox` per page: `{ 2: [x0, y0, x1, y1] }`
 * - `info`         the `/Info` dictionary: `{ Title, Author, ... }`
 * - `fields`       AcroForm fields, one widget each: `{ page, name, rect, type: "text" | "checkbox", value?, checked? }`
 * - `password`     RC4 40-bit encryption (not combinable with `links`, `outline`, `info` or `fields`)
 *
 * Line fields (`TestPdfLine`): `text x y size font turn` and `rise` (Ts), `charSpacing` (Tc), `wordSpacing` (Tw).
 * `text` may use any character of WinAnsiEncoding (Latin-1, curly quotes, dashes, the euro sign); others throw.
 * `makeRawPdf(objects, trailerExtra?)` writes hand-written objects; `makePdf` ends by calling it.
 */
import { createHash } from "node:crypto";

export interface TestPdfLine {
  text: string;
  x: number;
  /** PDF y (bottom-up), on a 612 x 792 page. */
  y: number;
  size?: number;
  /** A standard-14 base font, default Helvetica (e.g. "Helvetica-Bold", "Times-Roman"). */
  font?: string;
  /** Quarter turns counterclockwise (1: the line reads upward, as on a table printed sideways). */
  turn?: 0 | 1 | 2 | 3;
  /** Text rise in points (`Ts`): positive lifts the line, as for a superscript. */
  rise?: number;
  /** Extra space after every character (`Tc`). */
  charSpacing?: number;
  /** Extra space after every space character (`Tw`). */
  wordSpacing?: number;
}

type Box = [number, number, number, number];

export interface TestPdfOutlineEntry {
  title: string;
  page: number;
  children?: TestPdfOutlineEntry[];
}

export interface TestPdfField {
  page: number;
  /** The field's partial name (`/T`). */
  name: string;
  rect: Box;
  type: "text" | "checkbox";
  /** Text fields: the typed value (`/V`). Left out: an empty field. */
  value?: string;
  /** Checkboxes: ticked (`/V /Yes`) or not (`/V /Off`). */
  checked?: boolean;
}

export interface TestPdfOptions {
  /** Lines per page; one array entry per page. */
  pages: TestPdfLine[][];
  /** Extra unreferenced stream bytes, to make a large file. */
  paddingBytes?: number;
  /** 1-based pages whose page object is not a dictionary: PDF.js fails to read them (a "partial" result). */
  brokenPages?: number[];
  links?: { page: number; rect: Box; url: string }[];
  rules?: { page: number; x1: number; y1: number; x2: number; y2: number; width?: number }[];
  rects?: { page: number; x: number; y: number; w: number; h: number; fill?: number | false }[];
  images?: { page: number; x: number; y: number; w: number; h: number }[];
  outline?: TestPdfOutlineEntry[];
  rotate?: Record<number, 0 | 90 | 180 | 270>;
  cropBox?: Record<number, Box>;
  info?: Record<string, string>;
  /** Fill-in form fields: an `/AcroForm` with one widget annotation per entry. */
  fields?: TestPdfField[];
  password?: string;
}

/** Text matrix rows [a b c d] for a line turned `turn` quarter turns counterclockwise. */
const TURNS: Record<number, string> = { 0: "1 0 0 1", 1: "0 1 -1 0", 2: "-1 0 0 -1", 3: "0 -1 1 0" };

function escapePdfText(text: string): string {
  return text.replace(/[\\()]/g, (ch) => `\\${ch}`);
}

/** Windows-1252 characters at bytes 0x80 to 0x9F, the part of WinAnsiEncoding that is not Latin-1. "\0" is an unused byte. */
const CP1252_HIGH =
  "\u20AC\0\u201A\u0192\u201E\u2026\u2020\u2021\u02C6\u2030\u0160\u2039\u0152\0\u017D\0" +
  "\0\u2018\u2019\u201C\u201D\u2022\u2013\u2014\u02DC\u2122\u0161\u203A\u0153\0\u017E\u0178";

/**
 * Page text as the bytes of WinAnsiEncoding, escaped for a literal string. A character the encoding does
 * not have is an error: writing only its low byte would put a different character on the page.
 */
function pageText(text: string): string {
  let bytes = "";
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    const high = code > 0xff ? CP1252_HIGH.indexOf(ch) : -1;
    if (code <= 0xff) bytes += ch;
    else if (high >= 0) bytes += String.fromCharCode(0x80 + high);
    else {
      const hex = code.toString(16).toUpperCase().padStart(4, "0");
      throw new Error(`makePdf: cannot write "${ch}" (U+${hex}) with a standard font; use makeRawPdf with an embedded font`);
    }
  }
  return escapePdfText(bytes);
}

/** A text string object (a title or a bookmark): a literal string for plain ASCII, otherwise UTF-16BE in hex. */
function textString(text: string): string {
  if (/^[\x20-\x7E]*$/.test(text)) return `(${escapePdfText(text)})`;
  let hex = "FEFF";
  for (let i = 0; i < text.length; i++) hex += text.charCodeAt(i).toString(16).toUpperCase().padStart(4, "0");
  return `<${hex}>`;
}

/** Pages with a running header, a page-number footer and two body lines. */
export function reportPages(pageCount: number): TestPdfLine[][] {
  return Array.from({ length: pageCount }, (_, i) => {
    const n = i + 1;
    return [
      { text: "Quarterly Widget Review", x: 72, y: 750, size: 9 },
      { text: `Chapter ${n} summary`, x: 72, y: 690, size: 16 },
      { text: `Body text for page ${n} explains the widgets in plain words.`, x: 72, y: 660, size: 11 },
      { text: `A second line on page ${n} keeps this a real paragraph of text.`, x: 72, y: 645, size: 11 },
      { text: String(n), x: 302, y: 40, size: 9 },
    ];
  });
}

/**
 * The one PDF writer. `objects[i]` is the body of object `i + 1`; object 1 must be the catalog.
 * Writes the header, each object, the cross-reference table and the trailer.
 * `trailerExtra` is added inside the trailer dictionary (for example `/Info 9 0 R`).
 */
export function makeRawPdf(objects: string[], trailerExtra = ""): Uint8Array {
  const chunks: Buffer[] = [];
  const offsets: number[] = [];
  let length = 0;
  const push = (data: string) => {
    const buf = Buffer.from(data, "latin1");
    chunks.push(buf);
    length += buf.length;
  };
  push("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n");
  objects.forEach((body, i) => {
    offsets[i + 1] = length;
    push(`${i + 1} 0 obj\n${body}\nendobj\n`);
  });
  const xrefOffset = length;
  push(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`);
  for (let id = 1; id <= objects.length; id++) {
    push(`${String(offsets[id]).padStart(10, "0")} 00000 n \n`);
  }
  const extra = trailerExtra ? ` ${trailerExtra}` : "";
  push(`trailer\n<< /Size ${objects.length + 1} /Root 1 0 R${extra} >>\nstartxref\n${xrefOffset}\n%%EOF\n`);
  return new Uint8Array(Buffer.concat(chunks));
}

// --- RC4 40-bit encryption (standard security handler, V 1 / R 2) ---

const PASSWORD_PAD = Buffer.from(
  "28BF4E5E4E758A4164004E56FFFA01082E2E00B6D0683E802F0CA9FE6453697A",
  "hex",
);

function rc4(key: Buffer, data: Buffer): Buffer {
  const s = Array.from({ length: 256 }, (_, i) => i);
  let j = 0;
  for (let i = 0; i < 256; i++) {
    j = (j + s[i] + key[i % key.length]) & 255;
    [s[i], s[j]] = [s[j], s[i]];
  }
  const out = Buffer.alloc(data.length);
  let a = 0;
  let b = 0;
  for (let n = 0; n < data.length; n++) {
    a = (a + 1) & 255;
    b = (b + s[a]) & 255;
    [s[a], s[b]] = [s[b], s[a]];
    out[n] = data[n] ^ s[(s[a] + s[b]) & 255];
  }
  return out;
}

const md5 = (data: Buffer): Buffer => createHash("md5").update(data).digest();
const padPassword = (password: string): Buffer =>
  Buffer.concat([Buffer.from(password, "latin1"), PASSWORD_PAD]).subarray(0, 32);

interface Encryption {
  /** Trailer entries (`/Encrypt n 0 R /ID [...]`), and the encrypt dictionary body. */
  encryptBody: string;
  idHex: string;
  encryptStream: (objectId: number, data: string) => string;
}

function makeEncryption(password: string): Encryption {
  const permissions = -4;
  const id = md5(Buffer.from("make-pdf-test-id", "latin1"));
  // Algorithm 3: /O from the owner password (the user password is reused as owner password).
  const ownerKey = md5(padPassword(password)).subarray(0, 5);
  const owner = rc4(ownerKey, padPassword(password));
  // Algorithm 2: the file key.
  const pBytes = Buffer.alloc(4);
  pBytes.writeInt32LE(permissions);
  const fileKey = md5(Buffer.concat([padPassword(password), owner, pBytes, id])).subarray(0, 5);
  // Algorithm 4: /U.
  const user = rc4(fileKey, PASSWORD_PAD);
  return {
    encryptBody: `<< /Filter /Standard /V 1 /R 2 /O <${owner.toString("hex")}> /U <${user.toString("hex")}> /P ${permissions} >>`,
    idHex: id.toString("hex"),
    encryptStream: (objectId, data) => {
      const suffix = Buffer.from([objectId & 255, (objectId >> 8) & 255, (objectId >> 16) & 255, 0, 0]);
      const objectKey = md5(Buffer.concat([fileKey, suffix])).subarray(0, 10);
      return rc4(objectKey, Buffer.from(data, "latin1")).toString("latin1");
    },
  };
}

export function makePdf({
  pages,
  paddingBytes = 0,
  brokenPages = [],
  links = [],
  rules = [],
  rects = [],
  images = [],
  outline = [],
  rotate = {},
  cropBox = {},
  info,
  fields = [],
  password,
}: TestPdfOptions): Uint8Array {
  if (password !== undefined && (links.length > 0 || outline.length > 0 || info || fields.length > 0)) {
    throw new Error("makePdf: `password` cannot be combined with `links`, `outline`, `info` or `fields` (only streams are encrypted)");
  }
  // Pages are 1-based. An item on a page that does not exist would be left out silently.
  const placedOn: Record<string, number[]> = {
    links: links.map((l) => l.page),
    rules: rules.map((r) => r.page),
    rects: rects.map((r) => r.page),
    images: images.map((im) => im.page),
    rotate: Object.keys(rotate).map(Number),
    cropBox: Object.keys(cropBox).map(Number),
    brokenPages,
  };
  for (const [option, numbers] of Object.entries(placedOn)) {
    const bad = numbers.find((n) => !Number.isInteger(n) || n < 1 || n > pages.length);
    if (bad !== undefined) throw new Error(`makePdf: \`${option}\` names page ${bad}, but the pages are 1 to ${pages.length}`);
  }
  const encryption = password !== undefined ? makeEncryption(password) : undefined;

  // Object allocator: reserve() hands out the next number, set() fills the body in.
  const objects: string[] = [];
  const reserve = (): number => objects.push("");
  const set = (id: number, body: string) => {
    objects[id - 1] = body;
  };
  const stream = (id: number, dict: string, data: string): string => {
    const bytes = encryption ? encryption.encryptStream(id, data) : data;
    return `<< ${dict}/Length ${Buffer.byteLength(bytes, "latin1")} >>\nstream\n${bytes}\nendstream`;
  };

  const catalogId = reserve();
  const treeId = reserve();
  const helveticaId = reserve();
  const pageIds = pages.map(() => {
    const pageId = reserve();
    reserve(); // its content stream, always the next number
    return pageId;
  });
  // Helvetica is F1; other base fonts follow the pages (F2, F3, ...).
  const fonts = ["Helvetica", ...new Set(pages.flat().map((l) => l.font ?? "Helvetica").filter((f) => f !== "Helvetica"))];
  const fontIds = fonts.map((_, i) => (i === 0 ? helveticaId : reserve()));
  const fontResources = fonts.map((_, i) => `/F${i + 1} ${fontIds[i]} 0 R`).join(" ");
  const fontObject = (name: string) => `<< /Type /Font /Subtype /Type1 /BaseFont /${name} /Encoding /WinAnsiEncoding >>`;

  const linkIds = links.map(() => reserve());
  const fieldIds = fields.map(() => reserve());
  const imageId = images.length > 0 ? reserve() : 0;
  const paddingId = paddingBytes > 0 ? reserve() : 0;

  // Outline tree: number every entry first so that /Parent, /Prev and /Next can point at them.
  interface Placed {
    entry: TestPdfOutlineEntry;
    id: number;
    kids: Placed[];
  }
  const place = (entries: TestPdfOutlineEntry[]): Placed[] =>
    entries.map((entry) => {
      const id = reserve();
      return { entry, id, kids: place(entry.children ?? []) };
    });
  const outlineRootId = outline.length > 0 ? reserve() : 0;
  const placed = place(outline);
  const countAll = (list: Placed[]): number => list.reduce((n, p) => n + 1 + countAll(p.kids), 0);
  const writeOutline = (list: Placed[], parentId: number) => {
    list.forEach((p, i) => {
      const page = pageIds[p.entry.page - 1];
      if (page === undefined) throw new Error(`makePdf: outline entry "${p.entry.title}" points at page ${p.entry.page}, which does not exist`);
      const parts = [
        `/Title ${textString(p.entry.title)}`,
        `/Parent ${parentId} 0 R`,
        `/Dest [${page} 0 R /Fit]`,
        list[i - 1] ? `/Prev ${list[i - 1].id} 0 R` : "",
        list[i + 1] ? `/Next ${list[i + 1].id} 0 R` : "",
        p.kids.length > 0 ? `/First ${p.kids[0].id} 0 R /Last ${p.kids[p.kids.length - 1].id} 0 R /Count ${countAll(p.kids)}` : "",
      ].filter(Boolean);
      set(p.id, `<< ${parts.join(" ")} >>`);
      writeOutline(p.kids, p.id);
    });
  };

  const infoId = info ? reserve() : 0;
  const encryptId = encryption ? reserve() : 0;

  set(
    catalogId,
    `<< /Type /Catalog /Pages ${treeId} 0 R${outlineRootId ? ` /Outlines ${outlineRootId} 0 R` : ""}${
      fields.length > 0
        ? ` /AcroForm << /Fields [${fieldIds.map((id) => `${id} 0 R`).join(" ")}] /DA (/Helv 0 Tf 0 g) /DR << /Font << /Helv ${helveticaId} 0 R >> >> >>`
        : ""
    } >>`,
  );
  set(treeId, `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pages.length} >>`);
  set(helveticaId, fontObject("Helvetica"));
  fonts.forEach((name, i) => {
    if (i > 0) set(fontIds[i], fontObject(name));
  });

  pages.forEach((lines, i) => {
    const pageNumber = i + 1;
    const pageId = pageIds[i];
    const drawing: string[] = [];
    for (const r of rects.filter((r) => r.page === pageNumber)) {
      const path = `${r.x} ${r.y} ${r.w} ${r.h} re`;
      drawing.push(r.fill === false ? `q ${path} S Q` : `q ${r.fill ?? 0} g ${path} f Q`);
    }
    for (const r of rules.filter((r) => r.page === pageNumber)) {
      drawing.push(`q ${r.width ?? 0.5} w ${r.x1} ${r.y1} m ${r.x2} ${r.y2} l S Q`);
    }
    for (const im of images.filter((im) => im.page === pageNumber)) {
      drawing.push(`q ${im.w} 0 0 ${im.h} ${im.x} ${im.y} cm /Im1 Do Q`);
    }
    const text = lines.map((l) => {
      const state = [
        l.charSpacing !== undefined ? `${l.charSpacing} Tc` : "",
        l.wordSpacing !== undefined ? `${l.wordSpacing} Tw` : "",
        l.rise !== undefined ? `${l.rise} Ts` : "",
      ].filter(Boolean);
      const reset = [
        l.charSpacing !== undefined ? "0 Tc" : "",
        l.wordSpacing !== undefined ? "0 Tw" : "",
        l.rise !== undefined ? "0 Ts" : "",
      ].filter(Boolean);
      const body = `/F${fonts.indexOf(l.font ?? "Helvetica") + 1} ${l.size ?? 11} Tf ${state.length > 0 ? `${state.join(" ")} ` : ""}${TURNS[l.turn ?? 0]} ${l.x} ${l.y} Tm (${pageText(l.text)}) Tj${reset.length > 0 ? ` ${reset.join(" ")}` : ""}`;
      return `BT ${body} ET`;
    });
    const content = [...drawing, ...text].join("\n");

    const annots = [
      ...links.flatMap((l, n) => (l.page === pageNumber ? [`${linkIds[n]} 0 R`] : [])),
      ...fields.flatMap((f, n) => (f.page === pageNumber ? [`${fieldIds[n]} 0 R`] : [])),
    ];
    const usesImage = images.some((im) => im.page === pageNumber);
    const dict = [
      "/Type /Page",
      `/Parent ${treeId} 0 R`,
      "/MediaBox [0 0 612 792]",
      rotate[pageNumber] !== undefined ? `/Rotate ${rotate[pageNumber]}` : "",
      cropBox[pageNumber] ? `/CropBox [${cropBox[pageNumber].join(" ")}]` : "",
      annots.length > 0 ? `/Annots [${annots.join(" ")}]` : "",
      `/Resources << /Font << ${fontResources} >>${usesImage ? ` /XObject << /Im1 ${imageId} 0 R >>` : ""} >>`,
      `/Contents ${pageId + 1} 0 R`,
    ].filter(Boolean);
    set(pageId, brokenPages.includes(pageNumber) ? "42" : `<< ${dict.join(" ")} >>`);
    set(pageId + 1, stream(pageId + 1, "", content));
  });

  links.forEach((l, n) => {
    set(
      linkIds[n],
      `<< /Type /Annot /Subtype /Link /Rect [${l.rect.join(" ")}] /Border [0 0 0] /A << /S /URI /URI (${escapePdfText(l.url)}) >> >>`,
    );
  });
  fields.forEach((f, n) => {
    const page = pageIds[f.page - 1];
    if (page === undefined) throw new Error(`makePdf: field "${f.name}" points at page ${f.page}, which does not exist`);
    const common = `/Type /Annot /Subtype /Widget /T (${escapePdfText(f.name)}) /Rect [${f.rect.join(" ")}] /F 4 /P ${page} 0 R`;
    if (f.type === "checkbox") {
      const state = f.checked ? "/Yes" : "/Off";
      set(fieldIds[n], `<< ${common} /FT /Btn /V ${state} /AS ${state} >>`);
    } else {
      const value = f.value !== undefined ? ` /V (${escapePdfText(f.value)})` : "";
      set(fieldIds[n], `<< ${common} /FT /Tx${value} /DA (/Helv 10 Tf 0 g) >>`);
    }
  });
  if (imageId) {
    set(imageId, stream(imageId, "/Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8 ", "\x80"));
  }
  if (paddingId) set(paddingId, stream(paddingId, "", " ".repeat(paddingBytes)));
  if (outlineRootId) {
    set(
      outlineRootId,
      `<< /Type /Outlines /First ${placed[0].id} 0 R /Last ${placed[placed.length - 1].id} 0 R /Count ${countAll(placed)} >>`,
    );
    writeOutline(placed, outlineRootId);
  }
  if (infoId && info) {
    set(infoId, `<< ${Object.entries(info).map(([k, v]) => `/${k} ${textString(v)}`).join(" ")} >>`);
  }
  if (encryption) set(encryptId, encryption.encryptBody);

  const trailer = [
    infoId ? `/Info ${infoId} 0 R` : "",
    encryption ? `/Encrypt ${encryptId} 0 R /ID [<${encryption.idHex}> <${encryption.idHex}>]` : "",
  ].filter(Boolean);
  return makeRawPdf(objects, trailer.join(" "));
}
