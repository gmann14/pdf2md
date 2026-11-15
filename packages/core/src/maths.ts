/**
 * Maths zones (IN-11).
 *
 * A formula reaches the converter as a cluster of short items. These helpers
 * find the visual lines that are formulas and put the pieces of a stacked
 * fraction in reading order. They protect maths from the prose rules (list,
 * heading, emphasis). They do not recover the maths: there is no LaTeX and no
 * `$` wrapper.
 */

/** The fields of a text item that the maths helpers read. */
export interface MathItem {
  str: string;
  x: number;
  y: number;
  width: number;
  fontSize: number;
  /** A word break follows this item, whatever the geometry says. */
  spaceAfter?: boolean;
}

/**
 * Tokens that mark a line as a formula. A hyphen, dash, middle dot, minus or
 * angle bracket alone does not: table cells ("$0 -"), ranges ("85th - 100th"),
 * headings ("14.1 Setup - IDE") and shell prompts use them too. Nor do `±`
 * and `×`, which fill the cells of results tables.
 */
const OPERATOR_TOKEN = /^[=+≤≥≠≈∑∏∫√∈∉⊂⊆∪∩∀∃∂∇∞→⇒⇔∘◦]$/;
const INLINE_MATH_SYMBOL = /[≤≥≠≈∑∏∫√∈∀∃]/;
const FUNCTION_NAMES = new Set([
  "sin", "cos", "tan", "log", "ln", "exp", "max", "min", "lim", "arg", "sup", "inf", "det",
  "sinh", "cosh", "tanh",
]);

/** True when the text of one visual line is a formula, not prose. */
export function isMathLine(text: string): boolean {
  const tokens = text.trim().split(/\s+/).filter(Boolean);
  if (tokens.length < 2) return false;
  let operators = 0;
  let strong = 0;
  let words = 0;
  for (const token of tokens) {
    if (OPERATOR_TOKEN.test(token)) {
      operators++;
      if (token !== "+") strong++;
    } else if (/^[(\[]?\p{L}{3,}(?:-\p{L}+)*[.,;:)\]]*$/u.test(token) && !FUNCTION_NAMES.has(token.toLowerCase().replace(/[.,;:)\]]+$/, ""))) {
      words++;
    } else if (/:\/\/|^www\.|@|\p{L}{3}\/|\/\p{L}{3}|[?&]\w+=|\p{L}{3}_\p{L}/u.test(token)) {
      // An address, a path or a code identifier is text, whatever symbols it holds.
      // Exactly three letters, not "three or more": the search is not anchored,
      // and an open count rescans a long run of letters from every position.
      words++;
    }
  }
  // A line that ends on a word and a full stop is a sentence ("S = S corporation.").
  const last = tokens[tokens.length - 1] as string;
  if (/^\p{L}{3,}\.$/u.test(last)) return false;
  // One word is allowed in a line of four or more parts that has an operator
  // other than `+` ("x = 0 otherwise"). Otherwise it is a label beside a symbol
  // ("+ Difference", "GNMT + RL 24.6").
  if (words > 1 || (words === 1 && (tokens.length < 4 || strong === 0))) return false;
  return operators >= 1 || INLINE_MATH_SYMBOL.test(text);
}

/**
 * Put the pieces of stacked fractions in reading order. Three rows in a stack
 * are a numerator, the baseline row and a denominator. Each numerator is moved,
 * with the denominator under it, to its place along the baseline row, so
 * `a + b` over `c + d` with `x =` before and `(2)` after reads
 * `x = a + b c + d (2)`. Every other item keeps its place.
 */
export function orderMathItems<T extends MathItem>(items: T[]): T[] {
  if (items.length < 3) return items;
  const sorted = [...items].sort((a, b) => a.y - b.y || a.x - b.x);
  const rows: T[][] = [];
  for (const item of sorted) {
    const row = rows[rows.length - 1];
    if (row && Math.abs(item.y - row[0].y) <= item.fontSize * 0.3) row.push(item);
    else rows.push([item]);
  }
  for (const row of rows) row.sort((a, b) => a.x - b.x);

  const stacks: Stack<T>[] = [];
  const taken = new Set<T>();
  for (let r = 0; r + 2 < rows.length; r++) {
    const mid = rows[r + 1] as T[];
    if (mid.some((item) => taken.has(item))) continue;
    for (const stack of stacksIn(rows[r] as T[], mid, rows[r + 2] as T[], taken)) {
      stacks.push(stack);
      for (const member of stack.members) taken.add(member);
    }
  }
  if (stacks.length === 0) return items;

  const moved = new Set<T>();
  for (const stack of stacks) for (const member of stack.members) moved.add(member);
  const kept = items.filter((item) => !moved.has(item));
  const place = new Map<T, number>();
  kept.forEach((item, index) => place.set(item, index));

  // For each baseline row: its kept items from left to right, the earliest
  // place in `kept` among those from each one rightwards, and the place after
  // the last of them. Found once per row, so that placing a stack does not
  // scan the whole block (that made a row of many fractions take cubic time).
  interface Anchors { xs: number[]; firstFrom: number[]; end: number }
  const anchorsByRow = new Map<T[], Anchors>();
  const anchorsOf = (baseline: T[]): Anchors => {
    let anchors = anchorsByRow.get(baseline);
    if (!anchors) {
      const onRow = baseline.filter((item) => place.has(item)).sort((a, b) => a.x - b.x);
      const firstFrom = new Array<number>(onRow.length);
      let first = Infinity;
      let end = 0;
      for (let i = onRow.length - 1; i >= 0; i--) {
        const at = place.get(onRow[i] as T) as number;
        first = Math.min(first, at);
        firstFrom[i] = first;
        end = Math.max(end, at + 1);
      }
      anchors = { xs: onRow.map((item) => item.x), firstFrom, end };
      anchorsByRow.set(baseline, anchors);
    }
    return anchors;
  };

  // A stack goes before the first kept item of its baseline row that lies to
  // its right, or after the last item of that row.
  const stacksBefore = new Map<number, Stack<T>[]>();
  for (const stack of stacks) {
    const { xs, firstFrom, end } = anchorsOf(stack.baseline);
    let low = 0;
    let high = xs.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if ((xs[mid] as number) > stack.x) high = mid;
      else low = mid + 1;
    }
    const at = low < xs.length ? (firstFrom[low] as number) : end;
    const here = stacksBefore.get(at);
    if (here) here.push(stack);
    else stacksBefore.set(at, [stack]);
  }

  const out: T[] = [];
  for (let index = 0; index <= kept.length; index++) {
    // Stacks that share a place are written left to right.
    for (const stack of (stacksBefore.get(index) ?? []).sort((a, b) => a.x - b.x)) {
      // The pieces of a stack come from other rows, so they may touch their new
      // neighbours by position only: keep them apart.
      const before = out[out.length - 1];
      if (before) before.spaceAfter = true;
      for (const member of stack.members) out.push(member);
      const lastMember = stack.members[stack.members.length - 1];
      if (lastMember) lastMember.spaceAfter = true;
    }
    if (index < kept.length) out.push(kept[index] as T);
  }
  return out;
}

interface Stack<T> {
  /** Left edge of the stack. */
  x: number;
  /** The numerator pieces, then the denominator pieces. */
  members: T[];
  /** The baseline row the stack sits on. */
  baseline: T[];
}

/** Groups of items on one row that touch each other, left to right. */
function touchingGroups<T extends MathItem>(row: T[]): T[][] {
  const groups: T[][] = [];
  for (const item of row) {
    const group = groups[groups.length - 1];
    const last = group?.[group.length - 1];
    if (group && last && item.x - (last.x + last.width) < item.fontSize * 0.3) group.push(item);
    else groups.push([item]);
  }
  return groups;
}

/** A group of items with its left and right edges. */
interface Span<T> {
  group: T[];
  left: number;
  right: number;
}

function spanOf<T extends MathItem>(group: T[]): Span<T> {
  let left = Infinity;
  let right = -Infinity;
  for (const item of group) {
    left = Math.min(left, item.x);
    right = Math.max(right, item.x + item.width);
  }
  return { group, left, right };
}

/** The stacks of three rows: a numerator over a denominator, both set close to the baseline row. */
function stacksIn<T extends MathItem>(top: T[], mid: T[], bottom: T[], taken: Set<T>): Stack<T>[] {
  const size = (mid[0] as T).fontSize;
  const near = (distance: number) => distance >= 0.3 * size && distance <= 1.0 * size;
  if (!near((mid[0] as T).y - (top[0] as T).y) || !near((bottom[0] as T).y - (mid[0] as T).y)) return [];
  const overlaps = (a: Span<T>, b: Span<T>) =>
    Math.min(a.right, b.right) - Math.max(a.left, b.left) >= 0.5 * Math.min(a.right - a.left, b.right - b.left);

  const stacks: Stack<T>[] = [];
  const usedBelow = new Set<Span<T>>();
  const lower = touchingGroups(bottom).map(spanOf);
  // Both rows run left to right, so a lower group that ends before one upper
  // group starts is of no use to the upper groups after it either.
  let start = 0;
  for (const upper of touchingGroups(top).map(spanOf)) {
    if (upper.group.some((item) => taken.has(item))) continue;
    while (start < lower.length && (lower[start] as Span<T>).right < upper.left) start++;
    let under: Span<T> | undefined;
    for (let i = start; i < lower.length && (lower[i] as Span<T>).left <= upper.right; i++) {
      const candidate = lower[i] as Span<T>;
      if (!usedBelow.has(candidate) && !candidate.group.some((item) => taken.has(item)) && overlaps(upper, candidate)) {
        under = candidate;
        break;
      }
    }
    if (!under) continue;
    usedBelow.add(under);
    stacks.push({ x: Math.min(upper.left, under.left), members: [...upper.group, ...under.group], baseline: mid });
  }
  return stacks;
}
