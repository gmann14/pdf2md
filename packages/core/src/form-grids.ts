/**
 * Flat forms (TB-24): forms with no fill-in fields, where the labels, the
 * boxes and the typed answers are all drawn on the page.
 *
 * The module is pure. The rules are measurements of the drawing (box, type
 * size, position); they do not understand the form. Coordinates are the ones
 * the text items use: y grows downwards and an item's `y` is its baseline.
 */
import { cleanText } from "./detection.js";
import type { Box, Grid } from "./rulings.js";

/**
 * Font name of a checkbox marker, `[x]` or `[ ]`: never bold, never escaped.
 * Same value as `FORM_MARK_FONT` in `form-fields.ts` (TB-23); the two files
 * are joined when both items are in.
 */
export const FORM_MARK_FONT = "__form_mark__";

/** What the rules read of a text item. `ExtractedItem` has all of these. */
export interface FormText {
  str: string;
  x: number;
  y: number;
  width: number;
  height: number;
  fontSize: number;
  fontName: string;
  page: number;
}

/** A text item made here, for the marker of a checkbox. */
export interface FormMark extends FormText {
  hasEOL: false;
  /** A word break follows the marker. */
  spaceAfter: true;
}

export interface CheckboxHit<T extends FormText> {
  square: Box;
  checked: boolean;
  /** The items to the right of the square, in reading order: the label. */
  label: T[];
  /** The tick or cross drawn as a letter inside the square, when there is one. */
  tick?: T;
}

/** One-character ticks and crosses drawn as text. */
const TICK_CHARACTERS = new Set(["X", "x", "×", "✓", "✔", "✕", "✖", "✗", "✘", "☒", "☑", "√"]);

/** pt; how far a label may start to the right of its square. */
const LABEL_REACH = 14;
/** The label words are joined until a gap wider than this many font sizes. */
const LABEL_GAP = 3;
/** pt; slack around a square when looking for the tick drawn inside it. */
const TICK_SLACK = 1.5;
/** pt; a widget whose centre is this close to a square is that square. */
const WIDGET_SLACK = 3;
/** The visual middle of a line of text, as a share of its font size above the baseline. */
const MIDDLE = 0.35;

const middleY = (item: FormText): number => item.y - MIDDLE * item.fontSize;
const middleX = (item: FormText): number => item.x + item.width / 2;
const squareMiddleY = (b: Box): number => (b.y1 + b.y2) / 2;
const squareMiddleX = (b: Box): number => (b.x1 + b.x2) / 2;

/** pt; height of a row bucket. */
const ROW = 4;

/** Things grouped by the row their vertical position falls in. */
function rowIndex<V>(values: V[], at: (value: V) => number): Map<number, V[]> {
  const rows = new Map<number, V[]>();
  for (const value of values) {
    const key = Math.floor(at(value) / ROW);
    const row = rows.get(key);
    if (row) row.push(value);
    else rows.set(key, [value]);
  }
  return rows;
}

/** The values whose row bucket meets `from`..`to`. */
function inRows<V>(rows: Map<number, V[]>, from: number, to: number): V[] {
  const out: V[] = [];
  for (let key = Math.floor(from / ROW); key <= Math.floor(to / ROW); key++) {
    const row = rows.get(key);
    if (row) for (const value of row) out.push(value);
  }
  return out;
}

/**
 * Finds the drawn checkboxes: each square with a label to its right.
 *
 * - A square that a form widget covers is skipped; TB-23 writes that one.
 * - A square is ticked when a one-character tick sits inside it. That item is
 *   the hit's `tick`; the caller takes it out of the text.
 * - A square with no label to its right is skipped (a label on the left is
 *   not handled).
 *
 * `squares` and `items` are the squares and items of one page, in the same
 * space. The items are not changed.
 */
export function findCheckboxes<T extends FormText>(
  squares: Box[],
  items: T[],
  widgetRects: Box[] = [],
): { boxes: CheckboxHit<T>[]; consumed: T[] } {
  const boxes: CheckboxHit<T>[] = [];
  const consumed: T[] = [];
  if (squares.length === 0 || items.length === 0) return { boxes, consumed };

  const usable = squares.filter(
    (square) =>
      !widgetRects.some(
        (rect) =>
          Math.abs((rect.x1 + rect.x2) / 2 - squareMiddleX(square)) <= WIDGET_SLACK &&
          Math.abs((rect.y1 + rect.y2) / 2 - squareMiddleY(square)) <= WIDGET_SLACK,
      ),
  );
  const taken = new Set<T>();

  // Items and squares by row, so that each square only looks at its own rows.
  const itemRows = rowIndex(items, middleY);
  const squareRows = rowIndex(usable, squareMiddleY);

  // Ticks first, so that a tick is never read as the start of a label.
  const ticks = new Map<Box, T>();
  for (const square of usable) {
    const tick = inRows(itemRows, square.y1 - TICK_SLACK, square.y2 + TICK_SLACK).find((item) => {
      if (taken.has(item) || !TICK_CHARACTERS.has(cleanText(item.str).trim())) return false;
      const cx = middleX(item);
      const cy = middleY(item);
      return (
        cx >= square.x1 - TICK_SLACK && cx <= square.x2 + TICK_SLACK &&
        cy >= square.y1 - TICK_SLACK && cy <= square.y2 + TICK_SLACK
      );
    });
    if (tick) {
      ticks.set(square, tick);
      taken.add(tick);
    }
  }

  const hits = new Map<Box, CheckboxHit<T>>();
  for (const square of usable) {
    const half = (square.y2 - square.y1) / 2;
    const mid = squareMiddleY(square);
    const near = inRows(itemRows, mid - half, mid + half);
    // The next square on this row bounds the label.
    let nextSquareX = Infinity;
    for (const other of inRows(squareRows, mid - half, mid + half)) {
      if (other !== square && other.x1 >= square.x2 && Math.abs(squareMiddleY(other) - mid) <= half) {
        nextSquareX = Math.min(nextSquareX, other.x1);
      }
    }
    const onRow = near
      .filter((item) => !taken.has(item) && Math.abs(middleY(item) - mid) <= half && item.x >= square.x2 - 1 && item.x < nextSquareX)
      .sort((a, b) => a.x - b.x);
    const first = onRow[0];
    if (!first || first.x - square.x2 > LABEL_REACH) continue;
    const label: T[] = [first];
    for (let i = 1; i < onRow.length; i++) {
      const prev = label[label.length - 1] as T;
      const next = onRow[i] as T;
      if (next.x - (prev.x + prev.width) > LABEL_GAP * prev.fontSize) break;
      label.push(next);
    }
    const tick = ticks.get(square);
    hits.set(square, { square, checked: tick !== undefined, label, ...(tick ? { tick } : {}) });
    for (const item of label) taken.add(item);
  }

  // Labels on the left ("Yes [ ] No [ ]") are not handled, and must not be
  // read as labels on the right: the tick of Yes would be written on No. The
  // last box of such a row has no label after it, and the label before it is
  // nearer to it than to the box on the label's other side. That label was
  // given to the box before: take it back, and go on leftwards along the row.
  for (const last of usable) {
    if (hits.has(last)) continue;
    let current = last;
    for (;;) {
      const half = (current.y2 - current.y1) / 2;
      const mid = squareMiddleY(current);
      let label: T | undefined;
      for (const item of inRows(itemRows, mid - half, mid + half)) {
        const end = item.x + item.width;
        if (Math.abs(middleY(item) - mid) > half || end > current.x1 + 1 || current.x1 - end > LABEL_REACH) continue;
        if (!label || end > label.x + label.width) label = item;
      }
      let before: Box | undefined;
      for (const other of inRows(squareRows, mid - half, mid + half)) {
        if (other === current || other.x2 > current.x1 || Math.abs(squareMiddleY(other) - mid) > half) continue;
        if (!before || other.x2 > before.x2) before = other;
      }
      const hit = before ? hits.get(before) : undefined;
      const first = hit?.label[0];
      if (!label || !before || !hit || !first || !hit.label.includes(label)) break;
      if (current.x1 - (label.x + label.width) >= first.x - before.x2) break;
      hits.delete(before);
      current = before;
    }
  }

  for (const square of usable) {
    const hit = hits.get(square);
    if (!hit) continue;
    boxes.push(hit);
    if (hit.tick) consumed.push(hit.tick);
  }
  // A tick whose square found no label stays in the text.
  return { boxes, consumed };
}

/** The marker item for a hit: `[x]` or `[ ]`, on the label's baseline, at the square. */
export function checkboxMark<T extends FormText>(hit: CheckboxHit<T>): FormMark {
  const first = hit.label[0] as T;
  const str = hit.checked ? "[x]" : "[ ]";
  return {
    str,
    x: hit.square.x1,
    y: first.y,
    width: hit.square.x2 - hit.square.x1,
    height: first.height,
    fontSize: first.fontSize,
    fontName: FORM_MARK_FONT,
    hasEOL: false,
    spaceAfter: true,
    page: first.page,
  };
}

// ---------------------------------------------------------------------------
// Field cells: a caption and its answer in one box.
// ---------------------------------------------------------------------------

/** A caption is at most this share of the largest type size of its cell. */
const CAPTION_SHARE = 0.85;
/** A grid is a form when it has this many field cells. */
const MIN_FIELD_CELLS = 3;

/** One output paragraph of a form grid. */
export interface FormCell {
  row: number;
  col: number;
  kind: "pair" | "caption" | "text";
  /** The written paragraph: `caption: answer`, a caption, or plain text. */
  text: string;
  /** The items that make it, in reading order. */
  items: FormText[];
  /** A pair: the caption as written (`Last name:`), and the items of the answer. */
  caption?: string;
  answer?: FormText[];
}

interface Run {
  items: FormText[];
  text: string;
  size: number;
  y: number;
}

/** Groups items into runs of one baseline (within half a font size), top to bottom. */
function runsOf(items: FormText[]): Run[] {
  const sorted = [...items].sort((a, b) => a.y - b.y || a.x - b.x);
  const runs: Run[] = [];
  for (const item of sorted) {
    const run = runs[runs.length - 1];
    if (run && Math.abs(item.y - run.y) <= 0.5 * Math.min(item.fontSize, run.size)) {
      run.items.push(item);
      run.size = Math.max(run.size, item.fontSize);
    } else {
      runs.push({ items: [item], text: "", size: item.fontSize, y: item.y });
    }
  }
  for (const run of runs) {
    run.items.sort((a, b) => a.x - b.x);
    run.text = run.items.map((item) => item.str.trim()).filter(Boolean).join(" ");
  }
  return runs.filter((run) => run.text !== "");
}

/** The caption and answer written as one line; no second colon when the caption has one. */
function pairText(caption: string, answer: string): string {
  return /[:：]$/.test(caption) ? `${caption} ${answer}` : `${caption}: ${answer}`;
}

/**
 * Reads a drawn grid as a form. A grid is a form when it has at least three
 * *field cells* (a closed cell with a small caption on top and an answer
 * below) and at least half of its cells that hold text are field cells or
 * lone captions. Anything else gives `null`, and the grid is left to the
 * table rules.
 *
 * - Field cell: a cell with two or more runs whose first run is a caption:
 *   its type is at most 0.85 times the largest in the cell and it lies in
 *   the top half of the cell. Real forms leave some cells open on a side, so
 *   `closed` is not asked. A caption and an answer of one size, told apart by
 *   font alone, are not read: bold lead-ins of data tables look the same
 *   (NIST framework tables), so those cells stay with the table rules.
 * - Caption alone: one run, smaller than 0.85 times `bodySize`, in the top
 *   half of the cell.
 * - Text cell: any other cell with text; its text is kept as it is.
 *
 * `items` and `grid` are in the same space (y down). Returns the paragraphs
 * in row-major order; empty cells give nothing.
 */
export function fillForm(grid: Grid, items: FormText[], bodySize: number): FormCell[] | null {
  const cells: FormCell[] = [];
  let fieldCells = 0;
  let captionCells = 0;
  let textCells = 0;
  const ordered = [...grid.cells].sort((a, b) => a.row - b.row || a.col - b.col);
  // Items by vertical position, so that a cell only looks at its own band.
  const byY = items
    .filter((item) => middleX(item) >= grid.left && middleX(item) <= grid.right)
    .map((item) => ({ item, cy: middleY(item) }))
    .sort((a, b) => a.cy - b.cy);
  for (const cell of ordered) {
    let lo = 0;
    let hi = byY.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if ((byY[mid] as { cy: number }).cy < cell.top) lo = mid + 1;
      else hi = mid;
    }
    const inside: FormText[] = [];
    for (let i = lo; i < byY.length && (byY[i] as { cy: number }).cy <= cell.bottom; i++) {
      const { item } = byY[i] as { item: FormText };
      const cx = middleX(item);
      if (cx >= cell.left && cx <= cell.right) inside.push(item);
    }
    const runs = runsOf(inside);
    const first = runs[0];
    if (!first) continue;
    const height = cell.bottom - cell.top;
    const inTopHalf = first.y <= cell.top + height / 2;
    const largest = Math.max(...runs.map((run) => run.size));
    if (runs.length >= 2 && inTopHalf) {
      const answerRuns = runs.slice(1);
      const smaller = first.size <= CAPTION_SHARE * largest;
      if (smaller) {
        fieldCells++;
        cells.push({
          row: cell.row,
          col: cell.col,
          kind: "pair",
          text: pairText(first.text, answerRuns.map((run) => run.text).join(" ")),
          items: runs.flatMap((run) => run.items),
          caption: pairText(first.text, "").trimEnd(),
          answer: answerRuns.flatMap((run) => run.items),
        });
        continue;
      }
    }
    if (runs.length === 1 && inTopHalf && first.size < CAPTION_SHARE * bodySize) {
      captionCells++;
      cells.push({ row: cell.row, col: cell.col, kind: "caption", text: first.text, items: first.items });
      continue;
    }
    textCells++;
    cells.push({
      row: cell.row,
      col: cell.col,
      kind: "text",
      text: runs.map((run) => run.text).join(" "),
      items: runs.flatMap((run) => run.items),
    });
  }
  const holding = fieldCells + captionCells + textCells;
  if (fieldCells < MIN_FIELD_CELLS || (fieldCells + captionCells) * 2 < holding) return null;
  return cells;
}
