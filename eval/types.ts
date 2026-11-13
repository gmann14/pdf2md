export interface HeadingTruth { title: string; level: number }
export interface ListItemTruth { text: string; ordered: boolean; depth: number; marker?: number }
export interface FootnoteTruth { marker: string; text: string }

/** The known answer for one document. Each field is filled by the item that builds its metric. */
export interface StructureTruth {
  headings: HeadingTruth[]; // EV-18
  tables: string[][][]; // EV-12: one grid of cell text per table, header row first
  listItems: ListItemTruth[]; // EV-13
  codeLines: string[]; // EV-14: lines inside fenced code, indent kept
  footnotes: FootnoteTruth[]; // EV-31
  blocks: string[]; // EV-11: blocks in reading order
}
