export type EscapeContext = "paragraph-start" | "inline" | "heading" | "table-cell" | "link-text" | "link-url";

export interface UrlSpan {
  start: number;
  end: number;
}

const URL_CANDIDATE = /https?:\/\/[^\s<>*`]+/g;
const URL_TRAILING = /[.,;:!?'"\u2019\u201D]/;
const CLOSERS: Record<string, string> = { ")": "(", "]": "[", "}": "{" };

/** Bare http(s) URLs in plain text: balanced brackets allowed, sentence punctuation at the end left out. */
export function findBareUrls(text: string): UrlSpan[] {
  const spans: UrlSpan[] = [];
  for (const match of text.matchAll(URL_CANDIDATE)) {
    const raw = match[0];
    const bodyStart = raw.indexOf("://") + 3;
    const depth: Record<string, number> = { "(": 0, "[": 0, "{": 0 };
    let end = raw.length;
    for (let i = bodyStart; i < raw.length; i++) {
      const ch = raw[i];
      if (ch in depth) depth[ch]++;
      else if (ch in CLOSERS && --depth[CLOSERS[ch]] < 0) {
        end = i;
        break;
      }
    }
    while (end > 0 && URL_TRAILING.test(raw[end - 1])) end--;
    if (end > bodyStart) spans.push({ start: match.index, end: match.index + end });
  }
  return spans;
}

const ASCII_PUNCT = /[!-\/:-@\[-`{-~]/;
const ALNUM = /[\p{L}\p{N}]/u;
const ENTITY = /^&(?:#\d{1,7}|#[xX][0-9a-fA-F]{1,6}|[A-Za-z][A-Za-z0-9]{1,31});/;
const AUTOLINK = /^<(?:https?:\/\/|mailto:)[^\s<>]*>/;

interface InlineResult {
  text: string;
  /** True when a `*` was escaped, so the text is star-rich. */
  starEscaped: boolean;
}

function escapeInline(text: string, context: EscapeContext, allStars: boolean): InlineResult {
  let starEscaped = false;
  const urls = context === "link-text" ? [] : findBareUrls(text);
  let nextUrl = 0;
  let out = "";
  let i = 0;
  while (i < text.length) {
    while (nextUrl < urls.length && urls[nextUrl].end <= i) nextUrl++;
    const url = urls[nextUrl];
    if (url && i >= url.start) {
      out += text.slice(i, url.end);
      i = url.end;
      continue;
    }
    const ch = text[i];
    const next = text[i + 1] ?? "";
    if (ch === "*" || ch === "_" || ch === "~") {
      let j = i;
      while (text[j] === ch) j++;
      const before = text[i - 1] ?? "";
      const after = text[j] ?? "";
      let keep: boolean;
      // The text edge counts as "not white space" for *, so a leading "* " is escaped.
      if (ch === "*") keep = !allStars && /\s/.test(before) && /\s/.test(after);
      else if (ch === "_") keep = (ALNUM.test(before) && ALNUM.test(after)) || (!/\S/.test(before) && !/\S/.test(after));
      else keep = j - i < 2;
      if (!keep && ch === "*") starEscaped = true;
      out += keep ? text.slice(i, j) : ("\\" + ch).repeat(j - i);
      i = j;
      continue;
    }
    if (ch === "<") {
      const auto = AUTOLINK.exec(text.slice(i));
      if (auto) {
        out += auto[0];
        i += auto[0].length;
        continue;
      }
      out += /[A-Za-z\/!?]/.test(next) ? "\\<" : "<";
    } else if (ch === "\\") out += next === "" || ASCII_PUNCT.test(next) ? "\\\\" : "\\";
    else if (ch === "`") out += "\\`";
    else if (ch === "&") out += ENTITY.test(text.slice(i)) ? "\\&" : "&";
    else if (ch === "]") out += context === "link-text" || next === "(" ? "\\]" : "]";
    else if (ch === "[") out += context === "link-text" || next === "^" ? "\\[" : "[";
    else if (ch === "|") out += context === "table-cell" ? "\\|" : "|";
    else out += ch;
    i++;
  }
  return { text: out, starEscaped };
}

/** Escapes what would start a block (heading, quote, list, rule) at the start of a paragraph or list item. */
export function escapeLineStart(markdown: string): string {
  if (/^#{1,6}(?=\s|$)/.test(markdown)) return "\\" + markdown;
  if (/^>/.test(markdown)) return "\\" + markdown;
  // A `*` between spaces is left alone inside a line, so it can open the text
  // once a list marker has been taken off ("1. * marks a required field").
  if (/^[-+*](?=\s|$)/.test(markdown)) return "\\" + markdown;
  if (/^(?:-[ \t]*){3,}$/.test(markdown) || /^(?:_[ \t]*){3,}$/.test(markdown) || /^=+$/.test(markdown)) {
    return "\\" + markdown;
  }
  if (/^\[[^\]]+\]:/.test(markdown)) return "\\" + markdown;
  return markdown.replace(/^(\d{1,9})([.)])(?=\s|$)/, "$1\\$2");
}

function escapeUrl(url: string): string {
  const clean = url.replace(/[\r\n]+/g, "").replace(/</g, "%3C").replace(/>/g, "%3E").replace(/\\/g, "%5C");
  let depth = 0;
  let balanced = true;
  for (const ch of clean) {
    if (ch === "(") depth++;
    else if (ch === ")" && --depth < 0) {
      balanced = false;
      break;
    }
  }
  return /\s/.test(clean) || !balanced || depth !== 0 ? `<${clean}>` : clean;
}

/**
 * Line breaks, with the white space around them, become one space. Written
 * without `\s*[\r\n]+\s*`: that pattern rescans a long run of spaces from
 * every start position (quadratic).
 */
function joinLines(text: string): string {
  if (!/[\r\n]/.test(text)) return text;
  const parts = text.split(/[\r\n]+/);
  const last = parts.length - 1;
  return parts
    .map((part, index) => (index === 0 ? part.trimEnd() : index === last ? part.trimStart() : part.trim()))
    .filter((part, index) => index === 0 || index === last || part.length > 0)
    .join(" ");
}

export function escapeMarkdownText(text: string, context: EscapeContext): string {
  if (context === "link-url") return escapeUrl(text);
  const oneLine = context === "inline" || context === "paragraph-start" ? text : joinLines(text);
  let first = escapeInline(oneLine, context, false);
  // Where one `*` had to be escaped (a footnote sign, a separator row such as
  // "* * *", code with `*=`), a lone `*` between spaces is escaped too: it
  // would otherwise be a bare `*` among escaped ones.
  if (first.starEscaped) first = escapeInline(oneLine, context, true);
  const inline = first.text;
  if (context === "paragraph-start") return escapeLineStart(inline);
  if (context === "heading") return inline.replace(/(^|\s)(#+\s*)$/, "$1\\$2");
  return inline;
}
