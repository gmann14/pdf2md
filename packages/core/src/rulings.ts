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
  const maxPathOps = options.maxPathOps ?? MAX_PATH_OPS;
  const count = list.fnArray.length;

  let pathOps = 0;
  for (let i = 0; i < count; i++) if (list.fnArray[i] === ops.constructPath) pathOps++;
  if (pathOps > maxPathOps) return { segments: [], pathOps, skipped: true };

  const strokeOps = new Set([
    ops.stroke, ops.closeStroke, ops.fillStroke, ops.eoFillStroke, ops.closeFillStroke, ops.closeEOFillStroke,
  ]);
  const closeOps = new Set([ops.closeStroke, ops.closeFillStroke, ops.closeEOFillStroke]);
  const fillOps = new Set([ops.fill, ops.eoFill]);

  const segments: Segment[] = [];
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
      const stroked = strokeOps.has(paintOp);
      const filled = fillOps.has(paintOp);
      if (!stroked && !filled) continue;
      const data = asPathData(Array.isArray(pathArgs) ? pathArgs[0] : undefined);
      if (!data) continue;

      for (const sp of splitSubpaths(data, ctm)) {
        if (sp.curved) continue;
        const candidates: [Point, Point][] = [];
        if (stroked) {
          const pts = sp.points;
          for (let k = 0; k + 1 < pts.length; k++) candidates.push([pts[k], pts[k + 1]]);
          if ((sp.closed || closeOps.has(paintOp)) && pts.length > 2) candidates.push([pts[pts.length - 1], pts[0]]);
        } else {
          const thin = thinRectangle(sp.points);
          if (thin) candidates.push(thin);
        }
        for (const [a, b] of candidates) {
          const rule = toRule(a, b);
          if (rule) segments.push(rule);
        }
      }
    }
  }
  return { segments, pathOps, skipped: false };
}
