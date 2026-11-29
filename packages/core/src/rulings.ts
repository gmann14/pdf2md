/**
 * Ruling lines: the horizontal and vertical lines a page draws, read from the
 * PDF.js operator list. This is step 1 of ruled (lattice) tables; see the
 * world-class spec, item TB-8.
 *
 * The module is pure. It does not import PDF.js (the caller passes `OPS`), it
 * does not log, and it knows nothing about the page. Coordinates stay in PDF
 * user space (y grows upwards).
 */

import { escapeMarkdownText } from "./escape.js";

/** A horizontal (y1 === y2) or vertical (x1 === x2) line. */
export interface Segment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface OperatorList {
  fnArray: ArrayLike<number>;
  argsArray: ArrayLike<unknown>;
}

/** The OPS numbers this module needs; pass the OPS object from getPdfjs(). */
export type RulingOps = Record<
  | "constructPath"
  | "save"
  | "restore"
  | "transform"
  | "paintFormXObjectBegin"
  | "paintFormXObjectEnd"
  | "beginAnnotation"
  | "endAnnotation"
  | "stroke"
  | "closeStroke"
  | "fill"
  | "eoFill"
  | "fillStroke"
  | "eoFillStroke"
  | "closeFillStroke"
  | "closeEOFillStroke",
  number
>;

/** Pages with more paths than this are drawings, not tables. */
export const MAX_PATH_OPS = 5000;
/** pt; shorter marks are ticks and dots. */
export const MIN_RULE_LENGTH = 4;
/** pt; a "horizontal" line may drift this much. */
export const MAX_RULE_SLANT = 1;
/** pt; a filled rectangle this thin is a line. */
export const MAX_RULE_THICKNESS = 2;

// PDF.js does not export names for the path data codes.
const PATH_MOVE = 0;
const PATH_LINE = 1;
const PATH_CURVE = 2;
const PATH_QUAD = 3;
const PATH_CLOSE = 4;

type Matrix = [number, number, number, number, number, number];
type Point = [number, number];

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

function multiply(m: Matrix, n: Matrix): Matrix {
  return [
    m[0] * n[0] + m[2] * n[1],
    m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3],
    m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4],
    m[1] * n[4] + m[3] * n[5] + m[5],
  ];
}

function apply(m: Matrix, x: number, y: number): Point {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

/** Reads six finite numbers from an array, a typed array or null. */
function asMatrix(value: unknown): Matrix | null {
  if (value === null || typeof value !== "object") return null;
  if (!Array.isArray(value) && !(value instanceof Float32Array) && !(value instanceof Float64Array)) return null;
  const arr = value as ArrayLike<unknown>;
  if (arr.length !== 6) return null;
  const out: number[] = [];
  for (let i = 0; i < 6; i++) {
    const n = arr[i];
    if (typeof n !== "number" || !Number.isFinite(n)) return null;
    out.push(n);
  }
  return out as Matrix;
}

function asPathData(value: unknown): ArrayLike<number> | null {
  if (value instanceof Float32Array || value instanceof Float64Array) return value;
  if (Array.isArray(value) && value.every((n) => typeof n === "number")) return value as number[];
  return null;
}

interface Subpath {
  points: Point[];
  curved: boolean;
  closed: boolean;
}

/** Splits path data into subpaths, mapping every point through the matrix. */
function splitSubpaths(data: ArrayLike<number>, ctm: Matrix): Subpath[] {
  const subpaths: Subpath[] = [];
  let current: Subpath | null = null;
  const start = (): Subpath => {
    const sp: Subpath = { points: [], curved: false, closed: false };
    subpaths.push(sp);
    return sp;
  };
  let i = 0;
  while (i < data.length) {
    const code = data[i];
    if (code === PATH_MOVE) {
      current = start();
      if (i + 2 >= data.length) break;
      current.points.push(apply(ctm, data[i + 1], data[i + 2]));
      i += 3;
    } else if (code === PATH_LINE) {
      if (i + 2 >= data.length) break;
      current ??= start();
      current.points.push(apply(ctm, data[i + 1], data[i + 2]));
      i += 3;
    } else if (code === PATH_CURVE) {
      current ??= start();
      current.curved = true;
      i += 7;
    } else if (code === PATH_QUAD) {
      current ??= start();
      current.curved = true;
      i += 5;
    } else if (code === PATH_CLOSE) {
      if (current) current.closed = true;
      i += 1;
    } else {
      // Unknown code: the rest of the data cannot be trusted.
      break;
    }
  }
  return subpaths;
}

/**
 * Turns a candidate line into a stored segment, or null when it is not a
 * horizontal or vertical rule of useful length.
 */
function toRule(a: Point, b: Point): Segment | null {
  const dx = Math.abs(b[0] - a[0]);
  const dy = Math.abs(b[1] - a[1]);
  if (![dx, dy, a[0], a[1], b[0], b[1]].every(Number.isFinite)) return null;
  if (dy <= MAX_RULE_SLANT && dx >= MIN_RULE_LENGTH) {
    const y = (a[1] + b[1]) / 2;
    return { x1: Math.min(a[0], b[0]), y1: y, x2: Math.max(a[0], b[0]), y2: y };
  }
  if (dx <= MAX_RULE_SLANT && dy >= MIN_RULE_LENGTH) {
    const x = (a[0] + b[0]) / 2;
    return { x1: x, y1: Math.min(a[1], b[1]), x2: x, y2: Math.max(a[1], b[1]) };
  }
  return null;
}

/** A four-point rectangle that is thin enough to be a drawn rule, as a candidate line. */
function thinRectangle(points: Point[]): [Point, Point] | null {
  let pts = points;
  if (pts.length === 5 && pts[4][0] === pts[0][0] && pts[4][1] === pts[0][1]) pts = pts.slice(0, 4);
  if (pts.length !== 4) return null;
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const width = maxX - minX;
  const height = maxY - minY;
  if (![width, height].every(Number.isFinite)) return null;
  if (height <= MAX_RULE_THICKNESS && width >= MIN_RULE_LENGTH) {
    const y = (minY + maxY) / 2;
    return [[minX, y], [maxX, y]];
  }
  if (width <= MAX_RULE_THICKNESS && height >= MIN_RULE_LENGTH) {
    const x = (minX + maxX) / 2;
    return [[x, minY], [x, maxY]];
  }
  return null;
}

/** The paint operators grouped by what they do to a path. */
function paintOps(ops: RulingOps) {
  return {
    stroke: new Set([ops.stroke, ops.closeStroke, ops.fillStroke, ops.eoFillStroke, ops.closeFillStroke, ops.closeEOFillStroke]),
    close: new Set([ops.closeStroke, ops.closeFillStroke, ops.closeEOFillStroke]),
    fill: new Set([ops.fill, ops.eoFill]),
  };
}

/**
 * Walks the painted paths of an operator list (the matrix, the save/restore
 * stack and form XObjects are followed) and calls `visit` with each painting
 * operator and its subpaths, already mapped through the current matrix.
 * Shared by the ruling-line and the square readers.
 *
 * A page with more than `maxPathOps` paths is a drawing: nothing is visited
 * and `skipped` is true.
 */
function walkPaths(
  list: OperatorList,
  ops: RulingOps,
  maxPathOps: number,
  visit: (paintOp: number, subpaths: Subpath[]) => void,
): { pathOps: number; skipped: boolean } {
  const count = list.fnArray.length;
  let pathOps = 0;
  for (let i = 0; i < count; i++) if (list.fnArray[i] === ops.constructPath) pathOps++;
  if (pathOps > maxPathOps) return { pathOps, skipped: true };

  let ctm: Matrix = IDENTITY;
  const stack: Matrix[] = [];
  for (let i = 0; i < count; i++) {
    const fn = list.fnArray[i];
    const args = list.argsArray[i];
    if (fn === ops.save) {
      stack.push(ctm);
    } else if (fn === ops.restore || fn === ops.paintFormXObjectEnd || fn === ops.endAnnotation) {
      const previous = stack.pop();
      if (previous) ctm = previous;
    } else if (fn === ops.beginAnnotation) {
      // An annotation is drawn from the page's own space, not from whatever
      // matrix the content before it left behind. Its arguments are
      // [id, rect, transform, matrix, ...]: the two matrices put the
      // annotation's drawing at its place on the page.
      stack.push(ctm);
      ctm = IDENTITY;
      if (Array.isArray(args)) {
        for (const value of [args[2], args[3]]) {
          const m = asMatrix(value);
          if (m) ctm = multiply(ctm, m);
        }
      }
    } else if (fn === ops.transform) {
      const m = asMatrix(args);
      if (m) ctm = multiply(ctm, m);
    } else if (fn === ops.paintFormXObjectBegin) {
      stack.push(ctm);
      const m = Array.isArray(args) ? asMatrix(args[0]) : null;
      if (m) ctm = multiply(ctm, m);
    } else if (fn === ops.constructPath) {
      if (!Array.isArray(args)) continue;
      const paintOp: unknown = args[0];
      const pathArgs: unknown = args[1];
      if (typeof paintOp !== "number") continue;
      const data = asPathData(Array.isArray(pathArgs) ? pathArgs[0] : undefined);
      if (!data) continue;
      visit(paintOp, splitSubpaths(data, ctm));
    }
  }
  return { pathOps, skipped: false };
}

/**
 * Reads ruling lines from an operator list. Stroked paths give their straight
 * edges; thin filled rectangles give one line along their centre. Curves,
 * slanted lines, unpainted paths and tiny marks are ignored.
 *
 * A page with more than `maxPathOps` paths is a drawing, not a table: the
 * result is then empty with `skipped: true`.
 */
export function segmentsFromOperatorList(
  list: OperatorList,
  ops: RulingOps,
  options: { maxPathOps?: number } = {},
): { segments: Segment[]; pathOps: number; skipped: boolean } {
  const paint = paintOps(ops);
  const segments: Segment[] = [];
  const { pathOps, skipped } = walkPaths(list, ops, options.maxPathOps ?? MAX_PATH_OPS, (paintOp, subpaths) => {
    const stroked = paint.stroke.has(paintOp);
    if (!stroked && !paint.fill.has(paintOp)) return;
    for (const sp of subpaths) {
      if (sp.curved) continue;
      const candidates: [Point, Point][] = [];
      if (stroked) {
        const pts = sp.points;
        for (let k = 0; k + 1 < pts.length; k++) candidates.push([pts[k], pts[k + 1]]);
        if ((sp.closed || paint.close.has(paintOp)) && pts.length > 2) candidates.push([pts[pts.length - 1], pts[0]]);
      } else {
        const thin = thinRectangle(sp.points);
        if (thin) candidates.push(thin);
      }
      for (const [a, b] of candidates) {
        const rule = toRule(a, b);
        if (rule) segments.push(rule);
      }
    }
  });
  return { segments: skipped ? [] : segments, pathOps, skipped };
}

// ---------------------------------------------------------------------------
// Squares (TB-24): small stroked boxes, the checkboxes of a drawn form.
// ---------------------------------------------------------------------------

/** A box: `x1 <= x2`, `y1 <= y2`. */
export interface Box {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

/** pt; the smallest and the largest side of a checkbox. */
export const MIN_BOX = 5;
export const MAX_BOX = 12;
/** pt; how far a corner may be from the corner of the box around it. */
const SQUARE_SLACK = 0.5;

/** The box a subpath draws when it is a closed, axis-aligned square of checkbox size. */
function squareOf(sp: Subpath, closedByPaint: boolean): Box | null {
  if (sp.curved) return null;
  let pts = sp.points;
  // A fifth point on the first one closes the path by itself.
  const returns = pts.length === 5 && pts[4][0] === pts[0][0] && pts[4][1] === pts[0][1];
  if (returns) pts = pts.slice(0, 4);
  if (pts.length !== 4 || !(sp.closed || closedByPaint || returns)) return null;
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const x1 = Math.min(...xs);
  const x2 = Math.max(...xs);
  const y1 = Math.min(...ys);
  const y2 = Math.max(...ys);
  const w = x2 - x1;
  const h = y2 - y1;
  if (![w, h].every(Number.isFinite)) return null;
  if (w < MIN_BOX || w > MAX_BOX || h < MIN_BOX || h > MAX_BOX) return null;
  if (Math.abs(w - h) > Math.max(1.5, 0.2 * Math.max(w, h))) return null;
  // Each point sits on one of the four corners, and all four corners are used.
  const corners = new Set<string>();
  for (const [x, y] of pts) {
    const cx = Math.abs(x - x1) <= SQUARE_SLACK ? 0 : Math.abs(x - x2) <= SQUARE_SLACK ? 1 : -1;
    const cy = Math.abs(y - y1) <= SQUARE_SLACK ? 0 : Math.abs(y - y2) <= SQUARE_SLACK ? 1 : -1;
    if (cx < 0 || cy < 0) return null;
    corners.add(`${cx}${cy}`);
  }
  return corners.size === 4 ? { x1, y1, x2, y2 } : null;
}

/**
 * Reads the small squares a page strokes: the boxes of a drawn form. A square
 * is a closed path of four axis-aligned corners with both sides between
 * `MIN_BOX` and `MAX_BOX` points and nearly equal. Only stroked paints count;
 * a square that is only filled is a bullet or a decoration. Coordinates stay
 * in PDF user space. Same `maxPathOps` stop as `segmentsFromOperatorList`.
 */
export function squaresFromOperatorList(
  list: OperatorList,
  ops: RulingOps,
  options: { maxPathOps?: number } = {},
): { squares: Box[]; pathOps: number; skipped: boolean } {
  const paint = paintOps(ops);
  const squares: Box[] = [];
  const { pathOps, skipped } = walkPaths(list, ops, options.maxPathOps ?? MAX_PATH_OPS, (paintOp, subpaths) => {
    if (!paint.stroke.has(paintOp)) return;
    for (const sp of subpaths) {
      const box = squareOf(sp, paint.close.has(paintOp));
      if (box) squares.push(box);
    }
  });
  return { squares: skipped ? [] : squares, pathOps, skipped };
}

// ---------------------------------------------------------------------------
// Grids (TB-9): which lines form a table, and where its cells are.
// ---------------------------------------------------------------------------

export interface Cell {
  row: number;
  col: number;
  rowSpan: number;
  colSpan: number;
  text: string;
  /** True when every side of the cell is drawn (or is an added outer side). */
  closed: boolean;
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface Grid {
  /** Column boundaries, left to right. */
  xs: number[];
  /** Row boundaries, top to bottom. */
  ys: number[];
  /** Row-major order; `text` is "" until TB-10 fills it. */
  cells: Cell[];
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const SNAP = 1.5; // pt; lines this close are the same line
const JOIN_GAP = 3; // pt; pieces of one line with a gap this small are joined
const LINK_GAP = 6; // pt; lines this close belong to the same table
const EDGE_TOL = 2; // pt; slack when asking "is this cell side drawn?"
const MIN_TRACK = 3; // pt; a row or column narrower than this is a gutter
const OPEN_SIDE_MIN = 8; // pt; see addOpenSides
/** A page with more lines than this is a drawing; no grid is looked for. */
const MAX_LINES = 8000;
/** A group that would need more elementary cells than this is not a table. */
const MAX_ELEMENTARY_CELLS = 50_000;

/** A line on one axis: `pos` is its fixed coordinate, `from`..`to` its extent. */
interface Line {
  pos: number;
  from: number;
  to: number;
}

/** Snaps lines with nearly equal `pos` together, then joins pieces on each. */
function normaliseLines(lines: Line[]): Line[] {
  const sorted = [...lines].sort((a, b) => a.pos - b.pos || a.from - b.from);
  const out: Line[] = [];
  let i = 0;
  while (i < sorted.length) {
    let j = i + 1;
    while (j < sorted.length && sorted[j].pos - sorted[i].pos <= SNAP) j++;
    const cluster = sorted.slice(i, j);
    const pos = cluster.reduce((sum, l) => sum + l.pos, 0) / cluster.length;
    cluster.sort((a, b) => a.from - b.from);
    let cur: Line = { pos, from: cluster[0].from, to: cluster[0].to };
    for (let k = 1; k < cluster.length; k++) {
      const next = cluster[k];
      if (next.from <= cur.to + JOIN_GAP) cur.to = Math.max(cur.to, next.to);
      else {
        out.push(cur);
        cur = { pos, from: next.from, to: next.to };
      }
    }
    out.push(cur);
    i = j;
  }
  return out;
}

interface Item {
  horizontal: boolean;
  line: Line;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

function toItem(line: Line, horizontal: boolean): Item {
  return horizontal
    ? { horizontal, line, minX: line.from, maxX: line.to, minY: line.pos, maxY: line.pos }
    : { horizontal, line, minX: line.pos, maxX: line.pos, minY: line.from, maxY: line.to };
}

/** Groups items whose boxes are at most LINK_GAP apart (union-find over a sweep). */
function groupItems(items: Item[]): Item[][] {
  // Sweep down the page: a table's rules are stacked, so each line is only
  // compared with the few lines that start within LINK_GAP of its end.
  const order = items.map((_, i) => i).sort((a, b) => items[a].minY - items[b].minY);
  const parent = items.map((_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  };
  for (let a = 0; a < order.length; a++) {
    const p = items[order[a]];
    for (let b = a + 1; b < order.length; b++) {
      const q = items[order[b]];
      if (q.minY > p.maxY + LINK_GAP) break;
      if (q.minX > p.maxX + LINK_GAP || p.minX > q.maxX + LINK_GAP) continue;
      parent[find(order[b])] = find(order[a]);
    }
  }
  const groups = new Map<number, Item[]>();
  items.forEach((item, i) => {
    const root = find(i);
    const list = groups.get(root);
    if (list) list.push(item);
    else groups.set(root, [item]);
  });
  return [...groups.values()];
}

/** Step 4: add the outer sides a table does not draw. */
function addOpenSides(h: Line[], v: Line[]): void {
  const hMinX = Math.min(...h.map((l) => l.from));
  const hMaxX = Math.max(...h.map((l) => l.to));
  const hMinY = Math.min(...h.map((l) => l.pos));
  const hMaxY = Math.max(...h.map((l) => l.pos));
  const vMinX = Math.min(...v.map((l) => l.pos));
  const vMaxX = Math.max(...v.map((l) => l.pos));
  const vMinY = Math.min(...v.map((l) => l.from));
  const vMaxY = Math.max(...v.map((l) => l.to));
  const top = Math.min(hMinY, vMinY);
  const bottom = Math.max(hMaxY, vMaxY);
  if (vMinX - hMinX > OPEN_SIDE_MIN) v.push({ pos: hMinX, from: top, to: bottom });
  if (hMaxX - vMaxX > OPEN_SIDE_MIN) v.push({ pos: hMaxX, from: top, to: bottom });
  const left = Math.min(hMinX, vMinX);
  const right = Math.max(hMaxX, vMaxX);
  if (hMinY - vMinY > OPEN_SIDE_MIN) h.push({ pos: vMinY, from: left, to: right });
  if (vMaxY - hMaxY > OPEN_SIDE_MIN) h.push({ pos: vMaxY, from: left, to: right });
}

function distinctSorted(values: number[]): number[] {
  return [...new Set(values)].sort((a, b) => a - b);
}

function linesByPos(lines: Line[]): Map<number, Line[]> {
  const map = new Map<number, Line[]>();
  for (const l of lines) {
    const list = map.get(l.pos);
    if (list) list.push(l);
    else map.set(l.pos, [l]);
  }
  return map;
}

/** True when one line on `pos` covers from..to, give or take EDGE_TOL at each end. */
function covered(byPos: Map<number, Line[]>, pos: number, from: number, to: number): boolean {
  const list = byPos.get(pos);
  if (!list) return false;
  return list.some((l) => l.from <= from + EDGE_TOL && l.to >= to - EDGE_TOL);
}

function buildGrid(h: Line[], v: Line[]): Grid | null {
  addOpenSides(h, v);
  const xs = distinctSorted(v.map((l) => l.pos));
  const ys = distinctSorted(h.map((l) => l.pos));
  const nc = xs.length - 1;
  const nr = ys.length - 1;
  if (nc < 1 || nr < 1 || nc * nr > MAX_ELEMENTARY_CELLS) return null;

  // Which sides are drawn. drawnV[r * (nc + 1) + c]: the side at xs[c], row r.
  // drawnH[r * nc + c]: the side at ys[r], column c.
  const vBy = linesByPos(v);
  const hBy = linesByPos(h);
  const drawnV = new Uint8Array((nc + 1) * nr);
  const drawnH = new Uint8Array(nc * (nr + 1));
  for (let r = 0; r < nr; r++)
    for (let c = 0; c <= nc; c++) drawnV[r * (nc + 1) + c] = covered(vBy, xs[c], ys[r], ys[r + 1]) ? 1 : 0;
  for (let r = 0; r <= nr; r++)
    for (let c = 0; c < nc; c++) drawnH[r * nc + c] = covered(hBy, ys[r], xs[c], xs[c + 1]) ? 1 : 0;
  const sideV = (r: number, c: number) => drawnV[r * (nc + 1) + c] === 1;
  const sideH = (r: number, c: number) => drawnH[r * nc + c] === 1;

  // Merge neighbours whose shared side is not drawn.
  const parent = Array.from({ length: nr * nc }, (_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  };
  for (let r = 0; r < nr; r++)
    for (let c = 0; c < nc; c++) {
      if (c + 1 < nc && !sideV(r, c + 1)) parent[find(r * nc + c + 1)] = find(r * nc + c);
      if (r + 1 < nr && !sideH(r + 1, c)) parent[find((r + 1) * nc + c)] = find(r * nc + c);
    }
  const sets = new Map<number, number[]>();
  for (let i = 0; i < nr * nc; i++) {
    const root = find(i);
    const list = sets.get(root);
    if (list) list.push(i);
    else sets.set(root, [i]);
  }

  const makeCell = (row: number, col: number, rowSpan: number, colSpan: number, closed: boolean): Cell => ({
    row, col, rowSpan, colSpan, closed, text: "",
    left: xs[col], top: ys[row], right: xs[col + colSpan], bottom: ys[row + rowSpan],
  });

  const cells: Cell[] = [];
  for (const members of sets.values()) {
    const rowsOf = members.map((i) => Math.floor(i / nc));
    const colsOf = members.map((i) => i % nc);
    const r0 = Math.min(...rowsOf);
    const r1 = Math.max(...rowsOf);
    const c0 = Math.min(...colsOf);
    const c1 = Math.max(...colsOf);
    let outline = members.length === (r1 - r0 + 1) * (c1 - c0 + 1);
    for (let c = c0; outline && c <= c1; c++) outline = sideH(r0, c) && sideH(r1 + 1, c);
    for (let r = r0; outline && r <= r1; r++) outline = sideV(r, c0) && sideV(r, c1 + 1);
    if (outline) {
      cells.push(makeCell(r0, c0, r1 - r0 + 1, c1 - c0 + 1, true));
      continue;
    }
    // L shape or a gap in the outline: open cells, one run per column.
    const inSet = new Set(members);
    for (let c = c0; c <= c1; c++) {
      let start = -1;
      for (let r = r0; r <= r1 + 1; r++) {
        const here = r <= r1 && inSet.has(r * nc + c);
        const continues = here && start >= 0 && !sideH(r, c);
        if (start >= 0 && !continues) {
          cells.push(makeCell(start, c, r - start, 1, false));
          start = -1;
        }
        if (here && start < 0) start = r;
      }
    }
  }

  // A table has closed cells on at least two rows and two columns of real width.
  const rowsSeen = new Set<number>();
  const colsSeen = new Set<number>();
  for (const cell of cells) {
    if (!cell.closed) continue;
    for (let r = cell.row; r < cell.row + cell.rowSpan; r++) if (ys[r + 1] - ys[r] >= MIN_TRACK) rowsSeen.add(r);
    for (let c = cell.col; c < cell.col + cell.colSpan; c++) if (xs[c + 1] - xs[c] >= MIN_TRACK) colsSeen.add(c);
  }
  if (rowsSeen.size < 2 || colsSeen.size < 2) return null;

  cells.sort((a, b) => a.row - b.row || a.col - b.col);
  return { xs, ys, cells, left: xs[0], top: ys[0], right: xs[nc], bottom: ys[nr] };
}

/**
 * Finds the tables a set of ruling lines draws. Lines are horizontal or
 * vertical; y may grow in either direction, but `top` means the smaller y.
 * Pure: no text is involved. Cell `text` stays "" (TB-10 fills it).
 */
export function buildGrids(segments: Segment[]): Grid[] {
  const hRaw: Line[] = [];
  const vRaw: Line[] = [];
  for (const s of segments) {
    if (![s.x1, s.y1, s.x2, s.y2].every(Number.isFinite)) continue;
    if (s.y1 === s.y2) hRaw.push({ pos: s.y1, from: Math.min(s.x1, s.x2), to: Math.max(s.x1, s.x2) });
    else if (s.x1 === s.x2) vRaw.push({ pos: s.x1, from: Math.min(s.y1, s.y2), to: Math.max(s.y1, s.y2) });
  }
  if (hRaw.length + vRaw.length > MAX_LINES) return [];
  const items = [
    ...normaliseLines(hRaw).map((l) => toItem(l, true)),
    ...normaliseLines(vRaw).map((l) => toItem(l, false)),
  ];

  const grids: Grid[] = [];
  for (const group of groupItems(items)) {
    const h = group.filter((i) => i.horizontal).map((i) => ({ ...i.line }));
    const v = group.filter((i) => !i.horizontal).map((i) => ({ ...i.line }));
    if (h.length < 2 || v.length < 2) continue;
    const grid = buildGrid(h, v);
    if (grid) grids.push(grid);
  }
  return grids.sort((a, b) => a.top - b.top || a.left - b.left);
}

// ---------------------------------------------------------------------------
// Text in cells (TB-10 step A): fill a grid, and decide whether it is a table.
// ---------------------------------------------------------------------------

/** A word or run of text. `x` is the left edge, `y` the baseline (y grows downwards). */
export interface GridText {
  str: string;
  x: number;
  y: number;
  width: number;
  height: number;
  /**
   * The middle of the text, for text turned against the page (a column heading
   * that reads up the page). `width` runs along the text, so `x + width / 2`
   * is not its middle. Unset for text that reads the way the page does.
   */
  centre?: readonly [number, number];
}

/** At least this share of the text in the grid's box must sit in closed cells. */
export const MIN_CLOSED_TEXT_SHARE = 0.75;
/** At least this share of the roomy closed cells must hold text. */
export const MIN_FILLED_CELL_SHARE = 0.5;
/** At most this share of the roomy cells may be open. */
export const MAX_OPEN_CELL_SHARE = 0.34;
/** Cells with text must cover at least this share of the row x column slots. */
export const MIN_SLOT_FILL = 0.5;
export const MAX_GRID_COLUMNS = 20;

/** D1: refuse a grid when more than this share of its text cells span several tracks. */
export const MAX_SPANNING_SHARE = 1 / 3;
/** D2: a gap between two items on one baseline wider than this many text heights is a column gap. */
export const COLUMN_GAP_HEIGHTS = 1.5;
/** D2: this many rows with a column gap at the same x make a hidden column. */
export const HIDDEN_COLUMN_ROWS = 3;
/**
 * D2: a ruled column with more column gaps than this is taken as partly ruled
 * without comparing the gaps pair by pair (that takes gaps x gaps steps).
 */
export const MAX_COLUMN_GAPS = 1000;

/** D3: the fewest shared baselines that make a ruled row several rows. */
const SHARED_BASELINES_MIN = 3;

const BASELINE_TOL = 3; // pt; items this close vertically share a baseline
const STACK_TOL = 2; // pt; slack when matching baselines across cells
const TOUCH_GAP = 0.15; // share of text height; closer than this, items touch
const TOUCH_OVERLAP = 0.25; // share of text height; kerning and overprint
const NUMBER_LINE = /^[(\[$£€+\-]*\d[\d,.]*[)\]%]*$/;

interface WorkCell extends Cell {
  items: GridText[];
}

interface Track {
  start: number;
  end: number;
}

const hasText = (t: GridText): boolean => t.str.trim() !== "";
const centreX = (t: GridText): number => t.centre?.[0] ?? t.x + t.width / 2;
const centreY = (t: GridText): number => t.centre?.[1] ?? t.y - t.height / 2;
const isRoomy = (c: Cell): boolean => c.right - c.left >= MIN_TRACK && c.bottom - c.top >= MIN_TRACK;

function insideBox(grid: Grid, t: GridText): boolean {
  const x = centreX(t);
  const y = centreY(t);
  return x >= grid.left && x <= grid.right && y >= grid.top && y <= grid.bottom;
}

/** The items whose centre lies inside the grid's box (the ones a table takes over). */
export function itemsInGrid<T extends GridText>(grid: Grid, items: T[]): T[] {
  return items.filter((t) => hasText(t) && insideBox(grid, t));
}

/** Index of the track holding `value`, for sorted boundaries. */
function trackOf(bounds: number[], value: number): number {
  let lo = 0;
  let hi = bounds.length - 2;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (bounds[mid] <= value) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

const SCRIPT_SIZE = 0.85; // a raised or lowered mark is at most this share of its line's text height
const SUPERSCRIPT_RISE = 0.6; // share of text height; a mark raised less than this is on the line below it
const SUBSCRIPT_DROP = 0.35; // share of text height; a mark lowered less than this is on the line above it

interface Baseline {
  y: number;
  items: GridText[];
}

const tallest = (items: GridText[]): number => items.reduce((max, t) => Math.max(max, t.height), 0);

/**
 * True when `mark` is small text set just off the baseline of `line`: a
 * footnote sign, an exponent or a subscript. A real line of small text cannot
 * sit this close, because it has to clear the letters of its neighbour.
 */
function isScriptOf(mark: Baseline, line: Baseline, reach: number): boolean {
  const size = tallest(line.items);
  return tallest(mark.items) <= size * SCRIPT_SIZE && Math.abs(line.y - mark.y) < size * reach;
}

/**
 * Items grouped into baselines (y within BASELINE_TOL), each sorted left to
 * right. Raised and lowered marks join the line they belong to, so "Sales" with
 * a raised "1" reads "Sales1", not "1 Sales", and is one line, not two.
 */
function baselines(items: GridText[]): Baseline[] {
  const sorted = [...items].sort((a, b) => a.y - b.y || a.x - b.x);
  const grouped: Baseline[] = [];
  for (const item of sorted) {
    const last = grouped[grouped.length - 1];
    if (last && item.y - last.y <= BASELINE_TOL) last.items.push(item);
    else grouped.push({ y: item.y, items: [item] });
  }
  for (const line of grouped) line.y = line.items.reduce((sum, t) => sum + t.y, 0) / line.items.length;

  // The marks keep out of `y`: it stays the baseline of the line's own text.
  const lines: Baseline[] = [];
  for (let i = 0; i < grouped.length; i++) {
    const line = grouped[i];
    const below = grouped[i + 1];
    const above = lines[lines.length - 1];
    // A loop, not push(...items): a spread of a very long line overflows the call stack.
    if (below && isScriptOf(line, below, SUPERSCRIPT_RISE)) for (const item of line.items) below.items.push(item);
    else if (above && isScriptOf(line, above, SUBSCRIPT_DROP)) for (const item of line.items) above.items.push(item);
    else lines.push(line);
  }
  for (const line of lines) line.items.sort((a, b) => a.x - b.x);
  return lines;
}

/** Where a link applies: returns the URL an item is part of, if any. */
export type HrefOf = (item: GridText) => string | undefined;

interface Piece {
  sep: string;
  str: string;
  url?: string;
}

/** Pieces of one baseline: nothing between items that touch, one space otherwise. */
function linePieces(items: GridText[], hrefOf?: HrefOf): Piece[] {
  const pieces: Piece[] = [];
  let prevItem: GridText | null = null;
  let prevStr = "";
  for (const item of items) {
    let sep = "";
    if (prevItem) {
      const gap = item.x - (prevItem.x + prevItem.width);
      const size = Math.max(Math.min(prevItem.height, item.height), 1);
      const touching = gap > -size * TOUCH_OVERLAP && gap < size * TOUCH_GAP;
      if (!touching && !/\s$/.test(prevStr) && !/^\s/.test(item.str)) sep = " ";
    }
    pieces.push({ sep, str: item.str, url: hrefOf?.(item) });
    prevItem = item;
    prevStr = item.str;
  }
  return pieces;
}

/**
 * Writes pieces as Markdown text for a table cell. Neighbours that share a link
 * URL become one `[text](url)`, and neighbours with no link become one run, so
 * each run is escaped whole (a `*` is judged with the text around it).
 */
function writePieces(pieces: Piece[]): string {
  const merged: Piece[] = [];
  for (const piece of pieces) {
    const last = merged[merged.length - 1];
    if (last && last.url === piece.url) last.str += piece.sep + piece.str;
    else merged.push({ ...piece });
  }
  return merged
    .map((p) =>
      p.url
        ? `${p.sep}[${escapeMarkdownText(p.str.trim(), "link-text")}](${escapeMarkdownText(p.url, "link-url")})`
        : p.sep + escapeMarkdownText(p.str, "table-cell"),
    )
    .join("");
}

/** Joins items on one baseline (see linePieces). */
function joinLine(items: GridText[], hrefOf?: HrefOf): string {
  return writePieces(linePieces(items, hrefOf));
}

/** Baselines top to bottom joined with one space. A link that wraps is one link per line. */
function cellText(items: GridText[], hrefOf?: HrefOf): string {
  return baselines(items).map((line) => joinLine(line.items, hrefOf)).join(" ").replace(/\s+/g, " ").trim();
}

/** Step 4: drop tracks that are gutters or hold no text; renumber and recount the spans. */
function pruneTracks(
  cells: WorkCell[],
  xs: number[],
  ys: number[],
): { cells: WorkCell[]; cols: Track[]; rows: Track[] } {
  const nc = xs.length - 1;
  const nr = ys.length - 1;
  const keepCol = new Array<boolean>(nc).fill(false);
  const keepRow = new Array<boolean>(nr).fill(false);
  for (const cell of cells) {
    if (cell.items.length === 0) continue;
    for (let c = cell.col; c < cell.col + cell.colSpan; c++) keepCol[c] = true;
    for (let r = cell.row; r < cell.row + cell.rowSpan; r++) keepRow[r] = true;
  }
  const remap = (keep: boolean[], bounds: number[]) => {
    const index: number[] = [];
    const tracks: Track[] = [];
    keep.forEach((k, i) => {
      index.push(k ? tracks.length : -1);
      if (k) tracks.push({ start: bounds[i], end: bounds[i + 1] });
    });
    return { index, tracks };
  };
  const cols = remap(keepCol, xs);
  const rows = remap(keepRow, ys);
  const out: WorkCell[] = [];
  for (const cell of cells) {
    const cs = cols.index.slice(cell.col, cell.col + cell.colSpan).filter((i) => i >= 0);
    const rs = rows.index.slice(cell.row, cell.row + cell.rowSpan).filter((i) => i >= 0);
    if (cs.length === 0 || rs.length === 0) continue;
    out.push({ ...cell, col: cs[0], colSpan: cs.length, row: rs[0], rowSpan: rs.length });
  }
  return { cells: out, cols: cols.tracks, rows: rows.tracks };
}

/**
 * True when the lines of a cell read as one wrapped sentence: a line of three
 * or more words is followed by a line that starts in lower case.
 * Wrapped cells often have the same number of lines side by side; stacked rows
 * do not run on like that.
 */
function looksLikeWrappedProse(lines: string[]): boolean {
  let flows = 0;
  for (let i = 0; i + 1 < lines.length; i++) {
    const words = lines[i].match(/\p{L}{2,}/gu)?.length ?? 0;
    if (words >= 3 && /^["“‘'(]?\p{Ll}/u.test(lines[i + 1].trim())) flows++;
  }
  return flows >= 1;
}

/**
 * Step D3: when every text cell of a ruled row (at least two) has the same
 * number of baselines, and the baselines line up across the cells, the row is
 * several rows. Cells that really wrap rarely agree on how many lines they
 * have. Needs three or more lines: a two-line header that wraps in every cell
 * ("Run time of / Algorithm A") would otherwise be split in two.
 * Returns the shared baselines, or null.
 */
function sharedBaselines(cells: WorkCell[]): number[] | null {
  if (cells.length < 2) return null;
  if (cells.some((c) => looksLikeWrappedProse(baselines(c.items).map((l) => joinLine(l.items))))) return null;
  const lines = cells.map((c) => baselines(c.items).map((l) => l.y));
  const count = lines[0].length;
  if (count < SHARED_BASELINES_MIN || lines.some((l) => l.length !== count)) return null;
  const aligned = lines.every((l) => l.every((y, j) => Math.abs(y - lines[0][j]) <= STACK_TOL));
  return aligned ? lines[0] : null;
}

/**
 * Step 6: a ruled row that holds several rows of numbers is several rows. A
 * number does not wrap, so two numbers under each other are two rows.
 */
function splitStackedRows(cells: WorkCell[], rows: Track[]): { cells: WorkCell[]; rows: Track[] } {
  const split = new Map<number, number[]>();
  rows.forEach((_, r) => {
    const single = cells.filter((c) => c.row === r && c.rowSpan === 1 && c.items.length > 0);
    const shared = sharedBaselines(single);
    if (shared) {
      split.set(r, shared);
      return;
    }
    let best: number[] | null = null;
    let bestCell: WorkCell | null = null;
    for (const cell of single) {
      const lines = baselines(cell.items);
      const numeric = lines.length >= 2 && lines.every((l) => NUMBER_LINE.test(joinLine(l.items).replace(/\s+/g, "")));
      if (numeric && (!best || lines.length > best.length)) {
        best = lines.map((l) => l.y);
        bestCell = cell;
      }
    }
    if (!best || !bestCell) return;
    const base = best;
    const fits = single.every((c) =>
      c === bestCell || baselines(c.items).every((l) => base.some((y) => Math.abs(y - l.y) <= STACK_TOL)));
    if (fits) split.set(r, base);
  });
  if (split.size === 0) return { cells, rows };

  const start: number[] = [];
  const count: number[] = [];
  const newRows: Track[] = [];
  rows.forEach((track, r) => {
    start.push(newRows.length);
    const base = split.get(r);
    if (!base) {
      count.push(1);
      newRows.push(track);
      return;
    }
    count.push(base.length);
    base.forEach((y, j) => {
      newRows.push({
        start: j === 0 ? track.start : (base[j - 1] + y) / 2,
        end: j === base.length - 1 ? track.end : (y + base[j + 1]) / 2,
      });
    });
  });

  const out: WorkCell[] = [];
  for (const cell of cells) {
    const base = cell.rowSpan === 1 ? split.get(cell.row) : undefined;
    if (base) {
      const bands = base.map(() => [] as GridText[]);
      for (const item of cell.items) {
        let nearest = 0;
        base.forEach((y, j) => {
          if (Math.abs(y - item.y) < Math.abs(base[nearest] - item.y)) nearest = j;
        });
        bands[nearest].push(item);
      }
      bands.forEach((items, j) => out.push({ ...cell, row: start[cell.row] + j, rowSpan: 1, items }));
    } else {
      const last = cell.row + cell.rowSpan - 1;
      const row = start[cell.row];
      out.push({ ...cell, row, rowSpan: start[last] + count[last] - row });
    }
  }
  return { cells: out, rows: newRows };
}

/**
 * Step D2: true when, inside one ruled column, three or more rows show a gap
 * wider than COLUMN_GAP_HEIGHTS text heights at the same place. Such a grid has
 * columns the rules do not draw (a table with only horizontal rules and a few
 * vertical ones).
 */
function hasHiddenColumns(cells: WorkCell[]): boolean {
  const byColumn = new Map<number, { left: number; right: number; row: number }[]>();
  for (const cell of cells) {
    for (const line of baselines(cell.items)) {
      for (let i = 1; i < line.items.length; i++) {
        const prev = line.items[i - 1];
        const next = line.items[i];
        const left = prev.x + prev.width;
        const height = Math.max(prev.height, next.height);
        if (next.x - left > height * COLUMN_GAP_HEIGHTS) {
          const gaps = byColumn.get(cell.col) ?? [];
          gaps.push({ left, right: next.x, row: cell.row });
          byColumn.set(cell.col, gaps);
        }
      }
    }
  }
  for (const gaps of byColumn.values()) {
    if (gaps.length > MAX_COLUMN_GAPS) return true;
    for (const gap of gaps) {
      const rows = new Set(gaps.filter((o) => o.left <= gap.right && gap.left <= o.right).map((o) => o.row));
      if (rows.size >= HIDDEN_COLUMN_ROWS) return true;
    }
  }
  return false;
}

/**
 * Puts text into the cells of a grid and decides whether it is a table.
 * `options.href` says which items are part of a link; their text is written
 * as `[text](url)`. Returns a new grid (the input is not changed) with `text` filled in, gutters
 * and empty tracks removed and stacked number rows split; or null when the
 * grid does not look like a table (a diagram, a frame, a form of empty boxes).
 */
export function fillGrid(grid: Grid, items: GridText[], options: { href?: HrefOf } = {}): Grid | null {
  const nc = grid.xs.length - 1;
  const nr = grid.ys.length - 1;
  if (nc < 1 || nr < 1) return null;

  // Which cell holds each elementary slot.
  const cellAt = new Int32Array(nr * nc).fill(-1);
  const work: WorkCell[] = grid.cells.map((cell, i) => {
    for (let r = cell.row; r < cell.row + cell.rowSpan; r++)
      for (let c = cell.col; c < cell.col + cell.colSpan; c++) cellAt[r * nc + c] = i;
    return { ...cell, items: [] };
  });

  // Assign each item to the cell holding its centre.
  const inside = itemsInGrid(grid, items);
  let inClosed = 0;
  for (const item of inside) {
    const c = trackOf(grid.xs, centreX(item));
    const r = trackOf(grid.ys, centreY(item));
    const cell = work[cellAt[r * nc + c]];
    if (!cell) continue;
    cell.items.push(item);
    if (cell.closed) inClosed++;
  }

  // Accept or refuse, part 1: the share checks.
  if (inside.length === 0 || inClosed / inside.length < MIN_CLOSED_TEXT_SHARE) return null;
  const roomy = work.filter(isRoomy);
  const roomyClosed = roomy.filter((c) => c.closed);
  if (roomyClosed.length === 0) return null;
  if (roomyClosed.filter((c) => c.items.length > 0).length / roomyClosed.length < MIN_FILLED_CELL_SHARE) return null;
  if (roomy.filter((c) => !c.closed).length / roomy.length > MAX_OPEN_CELL_SHARE) return null;

  const pruned = pruneTracks(work, grid.xs, grid.ys);
  const stacked = splitStackedRows(pruned.cells, pruned.rows);
  const cols = pruned.cols;
  const rows = stacked.rows;
  const cells = stacked.cells;

  // Accept or refuse, part 2: the shape of the result.
  if (rows.length < 2 || cols.length < 2 || cols.length > MAX_GRID_COLUMNS) return null;
  // D4: a boxed title is two cells side by side, not a table.
  if (rows.length < 3 && cols.length < 3) return null;
  const withText = cells.filter((c) => c.items.length > 0);
  // A number does not wrap: a cell that still holds several lines of numbers
  // after the split step was misread (rows with headings between them, for
  // example). The text detector does better there, so the grid is refused.
  if (cells.some((c) => {
    const lines = baselines(c.items);
    return lines.length >= 2 && lines.every((l) => NUMBER_LINE.test(joinLine(l.items).replace(/\s+/g, "")));
  })) return null;
  // D1: a form page is mostly wide cells, not rows and columns.
  if (withText.filter((c) => c.rowSpan > 1 || c.colSpan > 1).length / withText.length > MAX_SPANNING_SHARE) return null;
  // D2: columns of text inside one ruled column mean the grid is only partly ruled.
  if (hasHiddenColumns(withText)) return null;
  if (withText.filter((c) => c.closed).length < 4) return null;
  if (new Set(withText.map((c) => c.col)).size < 2 || new Set(withText.map((c) => c.row)).size < 2) return null;
  const covered = new Set<number>();
  for (const cell of withText)
    for (let r = cell.row; r < cell.row + cell.rowSpan; r++)
      for (let c = cell.col; c < cell.col + cell.colSpan; c++) covered.add(r * cols.length + c);
  if (covered.size / (rows.length * cols.length) < MIN_SLOT_FILL) return null;

  const xs = [cols[0].start, ...cols.map((t) => t.end)];
  const ys = [rows[0].start, ...rows.map((t) => t.end)];
  const out: Cell[] = cells
    .map(({ items: cellItems, ...cell }) => ({
      ...cell,
      text: cellText(cellItems, options.href),
      left: xs[cell.col],
      top: ys[cell.row],
      right: xs[cell.col + cell.colSpan],
      bottom: ys[cell.row + cell.rowSpan],
    }))
    .sort((a, b) => a.row - b.row || a.col - b.col);
  return { xs, ys, cells: out, left: grid.left, top: grid.top, right: grid.right, bottom: grid.bottom };
}

/**
 * The grid as rows of strings, one per row and column. A spanning cell's text
 * goes in its first row and first column; the other slots are "".
 */
export function gridRows(grid: Grid): string[][] {
  const nr = Math.max(0, ...grid.cells.map((c) => c.row + c.rowSpan));
  const nc = Math.max(0, ...grid.cells.map((c) => c.col + c.colSpan));
  const rows = Array.from({ length: nr }, () => new Array<string>(nc).fill(""));
  for (const cell of grid.cells) rows[cell.row][cell.col] = cell.text;
  return rows;
}
