import { makeRawPdf } from "./make-pdf.js";

/** A PDF stream object: the dictionary, then the bytes. */
const stream = (data: string) => `<< /Length ${data.length} >>\nstream\n${data}\nendstream`;

/**
 * One page set in a Type 3 font. A Type 3 font draws each glyph from a small
 * drawing program inside the PDF. This one has no /ToUnicode map, so the only
 * text information is the character code and the glyph name that the
 * /Differences array gives that code.
 *
 * `glyphs` maps a character code to its glyph name. `text` is the content of a
 * PDF string literal (escape codes as octal, for example `\\001`).
 *
 * Objects: 1 catalog, 2 page tree, 3 page, 4 font, 5 page content, 6 the one
 * drawing program every glyph uses (a filled box).
 */
export function type3Pdf(glyphs: Record<number, string>, text: string): Uint8Array {
  const codes = Object.keys(glyphs).map(Number).sort((a, b) => a - b);
  const first = codes[0];
  const last = codes[codes.length - 1];
  const widths = Array.from({ length: last - first + 1 }, (_, i) => (glyphs[first + i] ? 600 : 0));
  const differences = codes.map((code) => `${code} /${glyphs[code]}`).join(" ");
  const charProcs = [...new Set(Object.values(glyphs))].map((name) => `/${name} 6 0 R`).join(" ");
  return makeRawPdf([
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    `<< /Type /Font /Subtype /Type3 /FontBBox [0 0 600 700] /FontMatrix [0.001 0 0 0.001 0 0] /CharProcs << ${charProcs} >> /Encoding << /Type /Encoding /Differences [${differences}] >> /FirstChar ${first} /LastChar ${last} /Widths [${widths.join(" ")}] >>`,
    stream(`BT /F1 12 Tf 72 700 Td (${text}) Tj ET`),
    stream("600 0 0 0 500 700 d1\n0 0 500 700 re f"),
  ]);
}
