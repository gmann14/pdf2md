import type { TestPdfLine } from "./make-pdf.js";

/** In 10pt Helvetica "A01 <FILLER>." is 219pt wide, "A01 <NARROW>." is 148pt and "A01 <FULL>." is 443pt. */
export const FILLER = "went down to the river and came back again";
export const NARROW = "walked to the river and back";
export const FULL =
  "went down to the river and came back again and then went home for tea at four with the others";

/** Left margin and the width of a FILLER line, in points. */
export const LEFT = 54;
export const COLUMN_WIDTH = 219;

export interface ColumnSpec {
  /** Lines read "<label>01 <filler>.", "<label>02 <filler>." and so on. */
  label: string;
  x: number;
  /** PDF y (bottom-up) of the first line. */
  top: number;
  count: number;
  size?: number;
  pitch?: number;
  filler?: string;
}

/** `count` numbered lines reading down one column. */
export function columnLines({
  label,
  x,
  top,
  count,
  size = 10,
  pitch = 12,
  filler = FILLER,
}: ColumnSpec): TestPdfLine[] {
  return Array.from({ length: count }, (_, i) => ({
    text: `${label}${String(i + 1).padStart(2, "0")} ${filler}.`,
    x,
    y: top - i * pitch,
    size,
  }));
}

/** Two columns of FILLER lines, labels `<prefix>A` and `<prefix>B`, with a gutter of `gutter` points. */
export function twoColumns(gutter: number, count = 30, top = 700, prefix = ""): TestPdfLine[] {
  return [
    ...columnLines({ label: `${prefix}A`, x: LEFT, top, count }),
    ...columnLines({ label: `${prefix}B`, x: LEFT + COLUMN_WIDTH + gutter, top, count }),
  ];
}

export function flat(markdown: string): string {
  return markdown.replace(/\s+/g, " ");
}

/** True when every label is present and they appear in this order. */
export function inOrder(markdown: string, ...labels: string[]): boolean {
  const text = flat(markdown);
  let from = 0;
  for (const label of labels) {
    const at = text.indexOf(label, from);
    if (at < 0) return false;
    from = at + label.length;
  }
  return true;
}
