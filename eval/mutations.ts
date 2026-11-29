/**
 * Deliberate damage to Markdown, used to test the evaluation gates.
 * Every mutation takes the Markdown of each page and returns new pages.
 * A gate is only trusted if it fails on the mutated output.
 * All mutations are deterministic: the same input and seed give the same output.
 */

export interface MutationContext {
  /** Seed for the pseudo-random generator. */
  seed: number;
  /** Lines the PDF repeats on most pages (running headers and footers). */
  furnitureLines: readonly string[];
}

export type Mutation = (pages: readonly string[], ctx: MutationContext) => string[];

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Small seeded generator (linear congruential). Returns numbers in [0, 1). */
export function rng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

export function shuffle<T>(items: readonly T[], random: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** Split Markdown into blocks at blank lines. A fenced code block stays in one piece. */
export function blocksOf(markdown: string): string[] {
  const blocks: string[] = [];
  let current: string[] = [];
  let inFence = false;
  const flush = () => {
    if (current.some((line) => line.trim() !== "")) blocks.push(current.join("\n"));
    current = [];
  };
  for (const line of markdown.split("\n")) {
    if (/^\s{0,3}(```|~~~)/.test(line)) inFence = !inFence;
    if (!inFence && line.trim() === "") flush();
    else current.push(line);
  }
  flush();
  return blocks;
}

export const joinBlocks = (blocks: readonly string[]): string => blocks.join("\n\n");

const isDivider = (line: string): boolean => /^\|[\s\-:|]+\|$/.test(line.trim());
const isTable = (block: string): boolean => {
  const lines = block.split("\n");
  return lines.length >= 2 && lines.every((line) => line.trim().startsWith("|")) && isDivider(lines[1]);
};
const isHeading = (block: string): boolean => /^#{1,6} /.test(block);
const isFence = (block: string): boolean => /^\s{0,3}(```|~~~)/.test(block);
const isList = (block: string): boolean => /^\s*([-*+]|\d+[.)])\s/.test(block);
const isFootnote = (block: string): boolean => /^\[\^[^\]]+\]:/.test(block);
const isProse = (block: string): boolean =>
  block.trim() !== "" && !isTable(block) && !isHeading(block) && !isFence(block) && !isList(block) && !isFootnote(block) && !block.startsWith("<!--");

const wordCount = (text: string): number => text.split(/\s+/).filter(Boolean).length;

/** Apply `fn` to every block of every page. `index` counts blocks over the whole document. */
function mapBlocks(pages: readonly string[], fn: (block: string, index: number) => string | string[] | null): string[] {
  let index = 0;
  return pages.map((page) =>
    joinBlocks(
      blocksOf(page).flatMap((block) => {
        const result = fn(block, index++);
        if (result === null) return [];
        return Array.isArray(result) ? result : [result];
      }),
    ),
  );
}

/** Apply `fn` to each line outside fenced code (`inFence` false) or inside it (`inFence` true). */
function mapLines(pages: readonly string[], fn: (line: string, inFence: boolean) => string | null): string[] {
  return pages.map((page) => {
    let inFence = false;
    const out: string[] = [];
    for (const line of page.split("\n")) {
      const isMarker = /^\s{0,3}(```|~~~)/.test(line);
      const result = fn(line, inFence && !isMarker);
      if (isMarker) inFence = !inFence;
      if (result !== null) out.push(result);
    }
    return out.join("\n");
  });
}

const cellsOf = (row: string): string[] => row.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((cell) => cell.trim());
const rowOf = (cells: readonly string[]): string => `| ${cells.join(" | ")} |`;

// ---------------------------------------------------------------------------
// Tier A: caught by text-level gates. Meaningful on real PDFs.
// ---------------------------------------------------------------------------

/** 1. Put the blocks of every page in a random order. */
export const shuffleBlocks: Mutation = (pages, ctx) =>
  pages.map((page, i) => joinBlocks(shuffle(blocksOf(page), rng(ctx.seed + i))));

/** 2. Sort the words of every paragraph alphabetically. Same words, no order. */
export const sortWordsInParagraphs: Mutation = (pages) =>
  mapBlocks(pages, (block) => (isProse(block) ? block.split(/\s+/).filter(Boolean).sort().join(" ") : block));

/** 3. Output the whole document twice. */
export const duplicateDocument: Mutation = (pages) => [...pages, ...pages];

/** 4. Repeat the first fifth of the blocks at the end. */
export const duplicateFirstFifth: Mutation = (pages) => {
  const all = pages.flatMap(blocksOf);
  const head = all.slice(0, Math.ceil(all.length * 0.2));
  const last = pages.length - 1;
  return pages.map((page, i) => (i === last ? joinBlocks([...blocksOf(page), ...head]) : page));
};

const LINK = /(?<!!)\[([^\]\n]+)\]\(((?:https?:\/\/|mailto:)[^)\s]+)\)/g;

/** 5. Point every link at a made-up address. */
export const wrongLinkTargets: Mutation = (pages) => {
  let n = 0;
  return pages.map((page) => page.replace(LINK, (_, text: string) => `[${text}](https://example.com/wrong-${++n})`));
};

/** 6. Keep every address but move each one to the next link. */
export const permuteLinkTargets: Mutation = (pages) => {
  const urls = pages.flatMap((page) => Array.from(page.matchAll(LINK), (m) => m[2]));
  if (new Set(urls).size < 2) return [...pages];
  let n = 0;
  return pages.map((page) => page.replace(LINK, (_, text: string) => `[${text}](${urls[(++n) % urls.length]})`));
};

/** 7. Delete whole paragraphs from the end until about 0.4% of the words are gone (never more than 0.45%). */
export const deleteSmallShareOfWords: Mutation = (pages) => {
  const total = pages.reduce((sum, page) => sum + wordCount(page), 0);
  const target = total * 0.004;
  const cap = total * 0.0045;
  let removed = 0;
  const out = [...pages];
  for (let p = out.length - 1; p >= 0 && removed < target; p--) {
    const blocks = blocksOf(out[p]);
    for (let b = blocks.length - 1; b >= 0 && removed < target; b--) {
      const words = wordCount(blocks[b]);
      if (isProse(blocks[b]) && !/\d/.test(blocks[b]) && removed + words <= cap) {
        removed += words;
        blocks.splice(b, 1);
      }
    }
    out[p] = joinBlocks(blocks);
  }
  return out;
};

/** 8. Delete every tenth block. */
export const deleteEveryTenthBlock: Mutation = (pages) => mapBlocks(pages, (block, i) => (i % 10 === 9 ? null : block));

const INVENTED = "Furthermore the marmalade committee postponed its quarterly zeppelin inspection until the glacier reopened.";

/** 9. Insert a made-up sentence after every fifth block. */
export const hallucinateParagraphs: Mutation = (pages) => mapBlocks(pages, (block, i) => (i % 5 === 4 ? [block, INVENTED] : block));

/** 10. Remove one space in every 700 between two lower-case words ("of the" becomes "ofthe"). */
export const joinSomeWords: Mutation = (pages) => {
  let n = 0;
  return mapBlocks(pages, (block) => (isProse(block) ? block.replace(/(?<=[a-z]{2}) (?=[a-z]{2})/g, (space) => (++n % 700 === 0 ? "" : space)) : block));
};

/** 11. Open bold that never closes and add a stray pipe line, on every fourth paragraph. Adds no words. */
export const unbalancedMarkers: Mutation = (pages) => {
  let n = 0;
  return mapBlocks(pages, (block) => (isProse(block) && n++ % 4 === 0 ? `**${block}\n| |` : block));
};

/**
 * 12. Read two columns straight across. The paragraph lines of each page are cut
 * into pieces of at most eight words, the first half of the pieces is treated as
 * the left column and the second half as the right column, and the pieces are
 * output left, right, left, right. Line breaks are kept as line breaks so that
 * no other count (such as space before punctuation) changes.
 */
export const interleaveTwoColumns: Mutation = (pages) =>
  pages.map((page) => {
    const blocks = blocksOf(page);
    const pieces: string[] = [];
    for (const line of blocks.filter(isProse).flatMap((block) => block.split("\n"))) {
      const words = line.split(/\s+/).filter(Boolean);
      for (let i = 0; i < words.length; i += 8) pieces.push(words.slice(i, i + 8).join(" "));
    }
    if (pieces.length < 4) return page;
    const half = Math.ceil(pieces.length / 2);
    const mixed: string[] = [];
    for (let i = 0; i < half; i++) {
      mixed.push(pieces[i]);
      if (pieces[half + i] !== undefined) mixed.push(pieces[half + i]);
    }
    let placed = false;
    return joinBlocks(
      blocks.flatMap((block) => {
        if (!isProse(block)) return [block];
        if (placed) return [];
        placed = true;
        return [mixed.join("\n")];
      }),
    );
  });

/** 13. Keep the link text, drop the address. */
export const dropAllLinks: Mutation = (pages) => pages.map((page) => page.replace(LINK, "$1"));

/** 14. Put the running header and footer lines back at the top of every page. */
export const reAddRunningHeaders: Mutation = (pages, ctx) =>
  ctx.furnitureLines.length === 0 ? [...pages] : pages.map((page) => joinBlocks([...ctx.furnitureLines, ...blocksOf(page)]));

// ---------------------------------------------------------------------------
// Tier B: need structure ground truth. Run on a small hand-written document.
// ---------------------------------------------------------------------------

/** 15. Merge the first two cells of every body row, so rows no longer match the header. */
export const breakTableColumns: Mutation = (pages) =>
  mapBlocks(pages, (block) => {
    if (!isTable(block)) return block;
    return block
      .split("\n")
      .map((line, i) => {
        const cells = cellsOf(line);
        return i < 2 || cells.length < 2 ? line : rowOf([`${cells[0]} ${cells[1]}`, ...cells.slice(2)]);
      })
      .join("\n");
  });

/** 16. Rotate the cells of each body row by its row number. Same cells, wrong columns. */
export const shuffleTableCells: Mutation = (pages) =>
  mapBlocks(pages, (block) => {
    if (!isTable(block)) return block;
    return block
      .split("\n")
      .map((line, i) => {
        if (i < 2) return line;
        const cells = cellsOf(line);
        const by = ((i - 2) % Math.max(cells.length - 1, 1)) + 1;
        return rowOf([...cells.slice(by), ...cells.slice(0, by)]);
      })
      .join("\n");
  });

/** 17. H1 becomes H3, H2 becomes H1, H3 becomes H2. */
export const rotateHeadingLevels: Mutation = (pages) =>
  mapLines(pages, (line, inFence) => {
    if (inFence) return line;
    const m = line.match(/^(#{1,3}) (.*)$/);
    if (!m) return line;
    const to = { 1: 3, 2: 1, 3: 2 }[m[1].length as 1 | 2 | 3];
    return `${"#".repeat(to)} ${m[2]}`;
  });

/** 18. Each heading becomes plain text and the paragraph after it becomes the heading. */
export const swapHeadingsAndBody: Mutation = (pages) =>
  pages.map((page) => {
    const blocks = blocksOf(page);
    for (let i = 0; i + 1 < blocks.length; i++) {
      const m = blocks[i].match(/^(#{1,6}) (.*)$/);
      if (m && isProse(blocks[i + 1])) {
        blocks[i] = m[2];
        blocks[i + 1] = `${m[1]} ${blocks[i + 1].replace(/\n/g, " ")}`;
        i++;
      }
    }
    return joinBlocks(blocks);
  });

/** 19. Lower-case every heading. */
export const lowerCaseHeadings: Mutation = (pages) =>
  mapLines(pages, (line, inFence) => (!inFence && /^#{1,6} /.test(line) ? line.toLowerCase() : line));

/** 20. Remove the fence lines, so code becomes ordinary text. */
export const stripCodeFences: Mutation = (pages) => pages.map((page) => page.replace(/^\s{0,3}(```|~~~).*\n?/gm, ""));

/** 21. Remove leading spaces inside fenced code. */
export const deIndentCode: Mutation = (pages) => mapLines(pages, (line, inFence) => (inFence ? line.replace(/^[ \t]+/, "") : line));

/** 22. Remove the indent of nested list items, so every item is top level. */
export const flattenLists: Mutation = (pages) =>
  mapLines(pages, (line, inFence) => (inFence ? line : line.replace(/^[ \t]+(?=([-*+]|\d+[.)])\s)/, "")));

/** 23. Delete footnote definitions and paste their text where the marker was. */
export const moveFootnotesIntoBody: Mutation = (pages) => {
  const notes = new Map<string, string>();
  for (const page of pages) for (const m of page.matchAll(/^\[\^([^\]]+)\]:\s*(.+)$/gm)) notes.set(m[1], m[2]);
  if (notes.size === 0) return [...pages];
  return pages.map((page) =>
    joinBlocks(blocksOf(page).filter((block) => !isFootnote(block))).replace(/\[\^([^\]]+)\]/g, (whole, id: string) => (notes.has(id) ? ` ${notes.get(id)}` : whole)),
  );
};

export const TEXT_MUTATIONS: Record<string, Mutation> = {
  "shuffle-blocks": shuffleBlocks,
  "sort-words-in-paragraphs": sortWordsInParagraphs,
  "duplicate-document": duplicateDocument,
  "duplicate-first-20pct": duplicateFirstFifth,
  "wrong-link-targets": wrongLinkTargets,
  "permute-link-targets": permuteLinkTargets,
  "delete-0.4pct-of-words": deleteSmallShareOfWords,
  "delete-every-tenth-block": deleteEveryTenthBlock,
  "hallucinate-paragraphs": hallucinateParagraphs,
  "join-some-words": joinSomeWords,
  "unbalanced-markers": unbalancedMarkers,
  "interleave-two-columns": interleaveTwoColumns,
  "drop-all-links": dropAllLinks,
  "re-add-running-headers": reAddRunningHeaders,
};

export const STRUCTURE_MUTATIONS: Record<string, Mutation> = {
  "break-table-columns": breakTableColumns,
  "shuffle-table-cells": shuffleTableCells,
  "rotate-heading-levels": rotateHeadingLevels,
  "swap-headings-and-body": swapHeadingsAndBody,
  "lower-case-headings": lowerCaseHeadings,
  "strip-code-fences": stripCodeFences,
  "de-indent-code": deIndentCode,
  "flatten-lists": flattenLists,
  "move-footnotes-into-body": moveFootnotesIntoBody,
};
