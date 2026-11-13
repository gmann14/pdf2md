import MarkdownIt from "markdown-it";
import { parseTables, tableShapeProblems } from "./tables";

export type ValidityRule =
  | "stray-pipe-line"
  | "ragged-table-row"
  | "one-column-table"
  | "mostly-empty-table"
  | "unclosed-fence"
  | "unpaired-asterisk"
  | "empty-heading"
  | "empty-link"
  | "raw-html"
  | "control-character"
  | "replacement-character";

export interface ValidityProblem {
  rule: ValidityRule;
  /** 1-based line in the Markdown. */
  line: number;
  text: string;
}

// text_join is switched off so that an escaped "\*" stays a separate
// "text_special" token and can be told apart from a bare "*".
const parser = new MarkdownIt({ html: true });
parser.core.ruler.disable("text_join");

const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

function cellCount(row: string): number {
  const inner = row.trim().replace(/^\|/, "").replace(/\|$/, "");
  return inner.split(/(?<!\\)\|/).length;
}

export function validityProblems(markdown: string): ValidityProblem[] {
  const problems: ValidityProblem[] = [];
  const lines = markdown.split("\n");
  const add = (rule: ValidityRule, index: number) => problems.push({ rule, line: index + 1, text: (lines[index] ?? "").slice(0, 120) });

  const tokens = parser.parse(markdown, {});
  const covered = new Uint8Array(lines.length); // 1 = table, 2 = code
  for (const token of tokens) {
    if (!token.map) continue;
    const mark = token.type === "table_open" ? 1 : token.type === "fence" || token.type === "code_block" ? 2 : 0;
    if (mark) for (let i = token.map[0]; i < token.map[1] && i < lines.length; i++) covered[i] = mark;
  }

  // Pipe lines that are not part of a table, and table rows of the wrong width.
  for (let i = 0; i < lines.length; i++) {
    if (covered[i] === 0 && lines[i].trimStart().startsWith("|")) add("stray-pipe-line", i);
  }
  for (const token of tokens) {
    if (token.type !== "table_open" || !token.map) continue;
    const width = cellCount(lines[token.map[0]]);
    for (let i = token.map[0] + 2; i < token.map[1]; i++) {
      if (lines[i].trim() !== "" && cellCount(lines[i]) !== width) add("ragged-table-row", i);
    }
  }

  // Tables with one column, or mostly empty cells (EV-12). parseTables and the table_open tokens list the same tables in order.
  const tableStarts = tokens.filter((token) => token.type === "table_open" && token.map).map((token) => (token.map as [number, number])[0]);
  const tableGrids = parseTables(markdown);
  tableGrids.forEach((grid, i) => {
    const [problem] = tableShapeProblems([grid]);
    const start = tableStarts[i];
    if (!problem || start === undefined) return;
    add(problem.includes("one column") ? "one-column-table" : "mostly-empty-table", start);
  });

  // A fence that is opened and never closed.
  let open: { index: number; char: string; length: number } | null = null;
  for (let i = 0; i < lines.length; i++) {
    const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(lines[i]);
    if (!match) continue;
    if (!open) open = { index: i, char: match[1][0], length: match[1].length };
    else if (match[1][0] === open.char && match[1].length >= open.length && match[2].trim() === "") open = null;
  }
  if (open) add("unclosed-fence", open.index);

  for (let t = 0; t < tokens.length; t++) {
    const token = tokens[t];
    const at = token.map ? token.map[0] : 0;
    if (token.type === "html_block") add("raw-html", at);
    if (token.type === "heading_open" && (tokens[t + 1]?.content ?? "").trim() === "") add("empty-heading", at);
    if (token.type !== "inline" || !token.children) continue;
    const kids = token.children;
    for (let k = 0; k < kids.length; k++) {
      const kid = kids[k];
      if (kid.type === "html_inline") add("raw-html", at);
      if (kid.type === "text" && kid.content.includes("*")) add("unpaired-asterisk", at);
      if (kid.type === "link_open") {
        const href = kid.attrGet("href") ?? "";
        let text = "";
        for (let j = k + 1; j < kids.length && kids[j].type !== "link_close"; j++) text += kids[j].content;
        if (href.trim() === "" || text.trim() === "") add("empty-link", at);
      }
    }
  }

  for (let i = 0; i < lines.length; i++) {
    if (CONTROL.test(lines[i])) add("control-character", i);
    if (lines[i].includes("\uFFFD")) add("replacement-character", i);
  }
  return problems;
}

/** Problems per rule, for the ratchet. */
export function validityCounts(markdown: string): Partial<Record<ValidityRule, number>> {
  const counts: Partial<Record<ValidityRule, number>> = {};
  for (const problem of validityProblems(markdown)) counts[problem.rule] = (counts[problem.rule] ?? 0) + 1;
  return counts;
}
