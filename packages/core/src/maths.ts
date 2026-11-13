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
    } else if (/:\/\/|^www\.|@|\p{L}{3,}\/|\/\p{L}{3,}|[?&]\w+=|\p{L}{3,}_\p{L}/u.test(token)) {
      // An address, a path or a code identifier is text, whatever symbols it holds.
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

  const moved = new Set<T>(stacks.flatMap((stack) => stack.members));
  const out = items.filter((item) => !moved.has(item));
  for (const stack of [...stacks].sort((a, b) => b.x - a.x)) {
    // Before the first item of the baseline row that lies to the right of the stack.
    let at = out.findIndex((item) => stack.baseline.includes(item) && item.x > stack.x);
    if (at < 0) {
      const lastOnBaseline = out.reduce((found, item, index) => (stack.baseline.includes(item) ? index : found), -1);
      at = lastOnBaseline + 1;
    }
    out.splice(at, 0, ...stack.members);
    // The pieces of a stack come from other rows, so they may touch their new
    // neighbours by position only: keep them apart.
    const before = out[at - 1];
    if (before) before.spaceAfter = true;
    const lastMember = stack.members[stack.members.length - 1];
    if (lastMember) lastMember.spaceAfter = true;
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

const left = (group: MathItem[]) => Math.min(...group.map((item) => item.x));
const right = (group: MathItem[]) => Math.max(...group.map((item) => item.x + item.width));

/** The stacks of three rows: a numerator over a denominator, both set close to the baseline row. */
function stacksIn<T extends MathItem>(top: T[], mid: T[], bottom: T[], taken: Set<T>): Stack<T>[] {
  const size = (mid[0] as T).fontSize;
  const near = (distance: number) => distance >= 0.3 * size && distance <= 1.0 * size;
  if (!near((mid[0] as T).y - (top[0] as T).y) || !near((bottom[0] as T).y - (mid[0] as T).y)) return [];
  const overlaps = (a: T[], b: T[]) =>
    Math.min(right(a), right(b)) - Math.max(left(a), left(b)) >= 0.5 * Math.min(right(a) - left(a), right(b) - left(b));

  const stacks: Stack<T>[] = [];
  const usedBelow = new Set<T[]>();
  const lower = touchingGroups(bottom);
  for (const upper of touchingGroups(top)) {
    if (upper.some((item) => taken.has(item))) continue;
    const under = lower.find((group) => !usedBelow.has(group) && !group.some((item) => taken.has(item)) && overlaps(upper, group));
    if (!under) continue;
    usedBelow.add(under);
    stacks.push({ x: Math.min(left(upper), left(under)), members: [...upper, ...under], baseline: mid });
  }
  return stacks;
}
