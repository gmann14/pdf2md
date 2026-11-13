/**
 * Ruling lines: the horizontal and vertical lines a page draws, read from the
 * PDF.js operator list. This is step 1 of ruled (lattice) tables; see the
 * world-class spec, item TB-8.
 *
 * The module is pure. It does not import PDF.js (the caller passes `OPS`), it
 * does not log, and it knows nothing about the page. Coordinates stay in PDF
 * user space (y grows upwards).
 */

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
    } else if (fn === ops.restore || fn === ops.paintFormXObjectEnd) {
      const previous = stack.pop();
      if (previous) ctm = previous;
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
  const order = items.map((_, i) => i).sort((a, b) => items[a].minX - items[b].minX);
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
      if (q.minX > p.maxX + LINK_GAP) break;
      if (q.minY > p.maxY + LINK_GAP || p.minY > q.maxY + LINK_GAP) continue;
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
