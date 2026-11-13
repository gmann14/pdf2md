/**
 * Fill-in form fields (an AcroForm). The text a person typed into a field and
 * the state of a checkbox are stored in the field, not in the page text, so
 * `readWidgets` reads them from the widget annotations and `widgetItems`
 * turns them into text items that sit where the field is drawn.
 */

/** Font name of a field value (written in bold). */
export const FORM_FONT = "__form__";
/** Font name of a checkbox marker, `[x]` or `[ ]`. Never bold, and never escaped. */
export const FORM_MARK_FONT = "__form_mark__";

/** Corners of a box: `[x1, y1, x2, y2]`, top-down, same frame as link rects. */
export type FormRect = [number, number, number, number];

export interface FormWidget {
  /** 1-based page number. */
  page: number;
  kind: "text" | "checkbox";
  /** The typed value, or `[x]` or `[ ]` for a checkbox. */
  text: string;
  rect: FormRect;
}

/** Where a text item sits: the part of `ExtractedItem` the placement rules read. */
export interface PlacedItem {
  str: string;
  x: number;
  y: number;
  width: number;
  height: number;
  page: number;
  columnOrder?: number;
}

/** A text item made from a widget. Structurally an `ExtractedItem`. */
export interface FormItem {
  str: string;
  x: number;
  y: number;
  width: number;
  height: number;
  fontSize: number;
  fontName: string;
  hasEOL: false;
  page: number;
  columnOrder?: number;
}

/** A checkbox is ticked when its value is anything but "Off" or empty. */
const OFF_VALUES = new Set(["", "Off"]);

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : undefined;
}

/** A string, or the strings of an array; anything else gives an empty list. */
function stringsOf(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.filter((entry): entry is string => typeof entry === "string");
  return [];
}

function readRect(value: unknown): [number, number, number, number] | undefined {
  if (!Array.isArray(value) || value.length !== 4) return undefined;
  const [a, b, c, d] = value as unknown[];
  if (![a, b, c, d].every((n) => typeof n === "number" && Number.isFinite(n))) return undefined;
  return [a as number, b as number, c as number, d as number];
}

/**
 * Read the widget annotations of one page. `frame` and `viewportHeight` are
 * the ones the link loop uses, so a rect lands in the page's reading frame.
 * A widget that is hidden, a push button, a password field, has no usable rect
 * or has nothing to write is skipped.
 */
export function readWidgets(
  annotations: unknown[],
  frame: (x: number, y: number) => [number, number],
  viewportHeight: number,
  page: number,
): FormWidget[] {
  const widgets: FormWidget[] = [];
  for (const raw of annotations ?? []) {
    const ann = asRecord(raw);
    if (!ann || ann.subtype !== "Widget") continue;
    if (ann.hidden === true || ann.pushButton === true || ann.password === true) continue;
    const box = readRect(ann.rect);
    if (!box) continue;
    const [ax, ay] = frame(box[0], viewportHeight - box[1]);
    const [bx, by] = frame(box[2], viewportHeight - box[3]);
    const rect: FormRect = [Math.min(ax, bx), Math.min(ay, by), Math.max(ax, bx), Math.max(ay, by)];

    if (ann.checkBox === true) {
      const value = stringsOf(ann.fieldValue)[0];
      const checked = value !== undefined && !OFF_VALUES.has(value);
      widgets.push({ page, kind: "checkbox", text: checked ? "[x]" : "[ ]", rect });
    } else if (ann.radioButton === true) {
      // Radio buttons are not checked against a real file: only a button that
      // states its own value is written.
      const buttonValue = ann.buttonValue;
      if (buttonValue === null || buttonValue === undefined) continue;
      const value = stringsOf(ann.fieldValue)[0];
      widgets.push({ page, kind: "checkbox", text: value === buttonValue ? "[x]" : "[ ]", rect });
    } else if (ann.fieldType === "Tx") {
      const text = stringsOf(ann.fieldValue).join(" ").replace(/[\r\n]+/g, " ").trim();
      if (text !== "") widgets.push({ page, kind: "text", text, rect });
    } else if (ann.fieldType === "Ch") {
      const options = Array.isArray(ann.options) ? ann.options : [];
      const shown = stringsOf(ann.fieldValue).map((entry) => {
        for (const option of options) {
          const o = asRecord(option);
          if (o && o.exportValue === entry && typeof o.displayValue === "string") return o.displayValue;
        }
        return entry;
      });
      const text = shown.join(", ").replace(/[\r\n]+/g, " ").trim();
      if (text !== "") widgets.push({ page, kind: "text", text, rect });
    }
  }
  return widgets;
}

/** The text of a widget is already on the page: an item with this string sits inside the widget. */
function alreadyOnPage(widget: FormWidget, sameText: PlacedItem[] | undefined): boolean {
  if (!sameText) return false;
  const [x1, y1, x2, y2] = widget.rect;
  return sameText.some((item) => {
    const cx = item.x + item.width / 2;
    const cy = item.y - item.height / 2;
    return cx >= x1 - 2 && cx <= x2 + 2 && cy >= y1 - 2 && cy <= y2 + 2;
  });
}

/** Pages where some item carries a `columnOrder` (a multi-column page). */
function columnPages(items: PlacedItem[]): Set<number> {
  const pages = new Set<number>();
  for (const item of items) if (item.columnOrder !== undefined) pages.add(item.page);
  return pages;
}

/**
 * Turn widgets into text items. `existing` is every item of the document: a
 * text widget whose value is already drawn in its box is skipped, and on a
 * multi-column page each new item takes the `columnOrder` of the nearest
 * existing item plus 0.5, so that it sorts beside it.
 */
export function widgetItems(widgets: FormWidget[], existing: PlacedItem[], bodySize: number): FormItem[] {
  if (widgets.length === 0) return [];
  const sameText = new Map<string, PlacedItem[]>();
  const byPage = new Map<number, PlacedItem[]>();
  const multiColumn = columnPages(existing);
  for (const item of existing) {
    const key = `${item.page}\u0000${item.str.trim()}`;
    const list = sameText.get(key);
    if (list) list.push(item);
    else sameText.set(key, [item]);
    if (multiColumn.has(item.page) && item.columnOrder !== undefined) {
      const onPage = byPage.get(item.page);
      if (onPage) onPage.push(item);
      else byPage.set(item.page, [item]);
    }
  }

  const items: FormItem[] = [];
  for (const widget of widgets) {
    if (widget.kind === "text" && alreadyOnPage(widget, sameText.get(`${widget.page}\u0000${widget.text.trim()}`))) {
      continue;
    }
    const [x1, y1, x2, y2] = widget.rect;
    const isMark = widget.kind === "checkbox";
    const item: FormItem = {
      str: widget.text,
      x: isMark ? x1 : x1 + 2,
      // A value: the bottom edge of the box, raised by a quarter of its height,
      // so its baseline is about level with a label printed beside the box.
      // A checkbox sits on the baseline of its label, so it is not raised: a
      // raised marker would bridge the gap to the line above.
      y: isMark ? y2 : y2 - 0.25 * (y2 - y1),
      width: widget.text.length * 0.5 * bodySize,
      height: bodySize,
      fontSize: bodySize,
      fontName: isMark ? FORM_MARK_FONT : FORM_FONT,
      hasEOL: false,
      page: widget.page,
    };
    const neighbours = byPage.get(widget.page);
    if (neighbours) {
      const cx = (x1 + x2) / 2;
      const cy = (y1 + y2) / 2;
      let best: PlacedItem | undefined;
      let bestDistance = Infinity;
      for (const other of neighbours) {
        const dx = other.x + other.width / 2 - cx;
        const dy = other.y - other.height / 2 - cy;
        const distance = dx * dx + dy * dy;
        if (distance < bestDistance) {
          best = other;
          bestDistance = distance;
        }
      }
      if (best?.columnOrder !== undefined) item.columnOrder = best.columnOrder + 0.5;
    }
    items.push(item);
  }
  return items;
}
