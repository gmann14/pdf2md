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

/** pt; a widget narrower or lower than this draws nothing a reader can see. */
const MIN_BOX_SIDE = 1;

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

/** The box of a widget in the page's reading frame, top-down; undefined when its rect is not usable. */
function widgetRect(
  ann: Record<string, unknown>,
  frame: (x: number, y: number) => [number, number],
  viewportHeight: number,
): FormRect | undefined {
  const box = readRect(ann.rect);
  if (!box) return undefined;
  const [ax, ay] = frame(box[0], viewportHeight - box[1]);
  const [bx, by] = frame(box[2], viewportHeight - box[3]);
  return [Math.min(ax, bx), Math.min(ay, by), Math.max(ax, bx), Math.max(ay, by)];
}

/**
 * The boxes of all the widgets of one page, in the same frame as `readWidgets`.
 * Every widget with a usable rect is here, also the ones `readWidgets` skips
 * (an empty text field, a hidden field, a push button). A square drawn under
 * any of them is the field's own box, not a drawn checkbox (TB-24).
 */
export function readWidgetRects(
  annotations: unknown[],
  frame: (x: number, y: number) => [number, number],
  viewportHeight: number,
): FormRect[] {
  const rects: FormRect[] = [];
  for (const raw of annotations ?? []) {
    const ann = asRecord(raw);
    if (!ann || ann.subtype !== "Widget") continue;
    const rect = widgetRect(ann, frame, viewportHeight);
    if (rect) rects.push(rect);
  }
  return rects;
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
    const rect = widgetRect(ann, frame, viewportHeight);
    if (!rect) continue;
    // A box with no area shows nothing on the page: a field hidden by its size.
    if (rect[2] - rect[0] < MIN_BOX_SIDE || rect[3] - rect[1] < MIN_BOX_SIDE) continue;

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

// ---------------------------------------------------------------------------
// Placing the widgets among the text items
// ---------------------------------------------------------------------------

/** pt; height of a row band of the page index. */
const BAND = 12;
/** A box that holds more text items than this is not a field showing its value. */
const MAX_ITEMS_IN_BOX = 200;
/** pt; a column gap is at least 20 pt wide, so a label is nearer than this. */
const MAX_LABEL_REACH = 18;
/** pt; how far above and below a box the nearest item is looked for. */
const NEAR_REACH = 60;

/** The items of one page by the band their middle falls in. */
type Bands = Map<number, PlacedItem[]>;

const middleY = (item: PlacedItem): number => item.y - item.height / 2;
const middleX = (item: PlacedItem): number => item.x + item.width / 2;

/** The items whose middle lies between `top` and `bottom`. */
function inBands(bands: Bands | undefined, top: number, bottom: number): PlacedItem[] {
  const out: PlacedItem[] = [];
  if (!bands) return out;
  const from = Math.floor(top / BAND);
  const to = Math.floor(bottom / BAND);
  const take = (list: PlacedItem[] | undefined) => {
    if (!list) return;
    for (const item of list) {
      const cy = middleY(item);
      if (cy >= top && cy <= bottom) out.push(item);
    }
  };
  // A very tall box: walk the bands that exist, not every band it spans.
  if (to - from > bands.size) {
    for (const [key, list] of bands) if (key >= from && key <= to) take(list);
  } else {
    for (let key = from; key <= to; key++) take(bands.get(key));
  }
  return out;
}

const squeeze = (text: string): string => text.replace(/\s+/g, "");

/**
 * The text of a widget is already on the page: the items inside the widget,
 * or some of them in a row, spell its value. Spaces and line breaks are not
 * compared, because a value drawn on two lines is two items.
 */
function alreadyOnPage(widget: FormWidget, bands: Bands | undefined): boolean {
  const [x1, y1, x2, y2] = widget.rect;
  const inside = inBands(bands, y1 - 2, y2 + 2).filter((item) => {
    const cx = middleX(item);
    return cx >= x1 - 2 && cx <= x2 + 2;
  });
  if (inside.length === 0 || inside.length > MAX_ITEMS_IN_BOX) return false;
  inside.sort((a, b) => (Math.abs(a.y - b.y) > a.height * 0.5 ? a.y - b.y : a.x - b.x));
  const want = squeeze(widget.text);
  const parts = inside.map((item) => squeeze(item.str));
  for (let i = 0; i < parts.length; i++) {
    let joined = "";
    for (let j = i; j < parts.length && joined.length < want.length; j++) {
      joined += parts[j];
      if (joined === want) return true;
    }
  }
  return false;
}

/**
 * Where a widget sorts on a multi-column page: right after the label that
 * ends at its left edge, or right before the label that starts at its right
 * edge (a checkbox), whichever is nearer. With no label beside it, right after
 * the nearest item.
 */
function columnOrderFor(rect: FormRect, bands: Bands | undefined, bodySize: number): number | undefined {
  if (!bands) return undefined;
  const [x1, y1, x2, y2] = rect;
  const cx = (x1 + x2) / 2;
  const cy = (y1 + y2) / 2;
  const reach = Math.min(1.5 * bodySize, MAX_LABEL_REACH);
  let label: PlacedItem | undefined;
  let labelGap = Infinity;
  for (const other of inBands(bands, y1 - 1, y2 + 1)) {
    if (other.columnOrder === undefined) continue;
    const gap = Math.max(x1 - (other.x + other.width), other.x - x2, 0);
    if (gap <= reach && gap < labelGap) {
      label = other;
      labelGap = gap;
    }
  }
  if (label?.columnOrder !== undefined) return label.columnOrder + (middleX(label) <= cx ? 0.5 : -0.5);

  let best: PlacedItem | undefined;
  let bestDistance = Infinity;
  for (const other of inBands(bands, cy - NEAR_REACH, cy + NEAR_REACH)) {
    if (other.columnOrder === undefined) continue;
    const dx = middleX(other) - cx;
    const dy = middleY(other) - cy;
    const distance = dx * dx + dy * dy;
    if (distance < bestDistance) {
      best = other;
      bestDistance = distance;
    }
  }
  if (best?.columnOrder !== undefined) return best.columnOrder + 0.5;

  // Far from every item: after the last item of the nearest band that has one.
  let nearest: PlacedItem | undefined;
  for (const other of bands.get(nearestKey(bands, Math.floor(cy / BAND)) ?? Number.NaN) ?? []) {
    if (other.columnOrder !== undefined && (nearest?.columnOrder ?? -Infinity) < other.columnOrder) nearest = other;
  }
  return nearest?.columnOrder !== undefined ? nearest.columnOrder + 0.5 : undefined;
}

/** The band keys of a page in order, built once per page. */
const sortedKeys = new WeakMap<Bands, number[]>();

/** The key of the band nearest to `key` among the bands of a page. */
function nearestKey(bands: Bands, key: number): number | undefined {
  let keys = sortedKeys.get(bands);
  if (!keys) sortedKeys.set(bands, (keys = [...bands.keys()].sort((a, b) => a - b)));
  let lo = 0;
  let hi = keys.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((keys[mid] as number) < key) lo = mid + 1;
    else hi = mid;
  }
  const below = keys[lo];
  const above = keys[lo - 1];
  if (below === undefined) return above;
  if (above === undefined) return below;
  return key - above <= below - key ? above : below;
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
 * multi-column page each new item takes a `columnOrder` beside its label
 * (see `columnOrderFor`), so that it sorts next to it.
 */
export function widgetItems(widgets: FormWidget[], existing: PlacedItem[], bodySize: number): FormItem[] {
  if (widgets.length === 0) return [];
  const byPage = new Map<number, Bands>();
  const multiColumn = columnPages(existing);
  for (const item of existing) {
    let bands = byPage.get(item.page);
    if (!bands) byPage.set(item.page, (bands = new Map()));
    const key = Math.floor(middleY(item) / BAND);
    const band = bands.get(key);
    if (band) band.push(item);
    else bands.set(key, [item]);
  }

  const items: FormItem[] = [];
  for (const widget of widgets) {
    const bands = byPage.get(widget.page);
    if (widget.kind === "text" && alreadyOnPage(widget, bands)) continue;
    const [x1, y1, , y2] = widget.rect;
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
    if (multiColumn.has(widget.page)) {
      const order = columnOrderFor(widget.rect, bands, bodySize);
      if (order !== undefined) item.columnOrder = order;
    }
    items.push(item);
  }
  // Widgets that share a label share its order: left to right, whatever the
  // order of the annotations in the file.
  return items.sort(
    (a, b) => a.page - b.page || (a.columnOrder ?? 0) - (b.columnOrder ?? 0) || a.y - b.y || a.x - b.x,
  );
}

/** True for the font names of the items made here. */
export function isFormFont(fontName: string): boolean {
  return fontName === FORM_FONT || fontName === FORM_MARK_FONT;
}
