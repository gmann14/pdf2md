// @vitest-environment node

import { describe, expect, it } from "vitest";
import { convert } from "./converter.js";
import { makePdf, type TestPdfLine } from "./testing/make-pdf.js";

/** A table row at `y`: one line per cell, at the column x positions. */
const row = (y: number, cells: string[], xs: number[]): TestPdfLine[] =>
  cells.map((text, c) => ({ text, x: xs[c] ?? 0, y, size: 10 }));

/** A full-width line of body text at `y`. */
const para = (y: number): TestPdfLine[] => [
  { text: "This paragraph introduces the figures that follow in the next section.", x: 72, y, size: 10 },
];

const column = (x: number, lines: string[]): TestPdfLine[] =>
  lines.map((text, i) => ({ text, x, y: 700 - i * 13, size: 10 }));

describe("prose in columns", () => {
  it("three columns of running text are not a table", async () => {
    const { markdown } = await convert(
      makePdf({
        pages: [
          [
            ...column(60, ["Our clinic opens at", "eight each morning", "and closes at six.", "Please call ahead", "to book a visit."]),
            ...column(230, ["Parking is free for", "all visitors at the", "rear of the building.", "Bring your card and", "a list of medicines."]),
            ...column(400, ["We offer flu shots", "from October each", "year at no charge.", "Ask at the desk for", "a leaflet today."]),
          ],
        ],
      }),
    );
    expect(markdown).not.toContain("| ---");
    expect(markdown).toContain("Our clinic opens at eight each morning and closes at six.");
    expect(markdown).toContain("Parking is free for all visitors at the rear of the building.");
  });

  it("a three-column table of short values is still a table", async () => {
    const { markdown } = await convert(
      makePdf({
        pages: [
          [
            ...para(740),
            ...row(700, ["Region", "Units", "Share"], [72, 200, 280]),
            ...row(686, ["East", "10", "40%"], [72, 200, 280]),
            ...row(672, ["West", "15", "60%"], [72, 200, 280]),
            ...row(658, ["North", "0", "0%"], [72, 200, 280]),
            ...para(620),
          ],
        ],
      }),
    );
    expect(markdown).toContain("| East");
  });

  it("two columns of wrapped sentences are read one after the other", async () => {
    const { markdown } = await convert(
      makePdf({
        pages: [
          [
            ...column(72, ["The river rises in the hills", "and runs south through", "the old market town.", "Boats once carried wool", "down to the coast."]),
            ...column(300, ["Its banks are lined with", "willows and tall reeds", "that shelter many birds.", "Walkers can follow the", "path for ten miles."]),
          ],
        ],
      }),
    );
    expect(markdown).not.toContain("| ---");
    expect(markdown).toContain("The river rises in the hills and runs south through the old market town.");
    expect(markdown).toContain("Its banks are lined with willows and tall reeds that shelter many birds.");
    expect(markdown.indexOf("Boats once carried")).toBeLessThan(markdown.indexOf("Its banks are lined"));
  });

  it("a glossary with a term column and a prose definition column is still a table", async () => {
    const { markdown } = await convert(
      makePdf({
        pages: [
          [
            ...para(740),
            ...row(700, ["Term", "Meaning"], [72, 200]),
            ...row(686, ["Yield", "The income earned on an investment over a year"], [72, 200]),
            ...row(672, ["Basis", "The original cost of an asset for tax purposes"], [72, 200]),
            ...row(658, ["Lien", "A legal claim on property until a debt is repaid"], [72, 200]),
            ...para(620),
          ],
        ],
      }),
    );
    expect(markdown).toContain("| Yield");
    expect(markdown).toContain("| Lien");
  });

  it("a table with one long notes column is still a table", async () => {
    const { markdown } = await convert(
      makePdf({
        pages: [
          [
            ...para(740),
            ...row(700, ["Item", "Count", "Notes"], [72, 150, 220]),
            ...row(686, ["Bolts", "40", "Check the thread before use and keep dry"], [72, 150, 220]),
            ...row(672, ["Nuts", "52", "Replace any that show rust or damage at all"], [72, 150, 220]),
            ...row(658, ["Washers", "90", "Sold in boxes of ten, return any spare ones"], [72, 150, 220]),
            ...para(620),
          ],
        ],
      }),
    );
    expect(markdown).toContain("| Bolts");
    expect(markdown).toContain("| Washers");
  });
});

describe("tables that hold a broken word", () => {
  it("keeps a table of numbers whose row label is hyphenated at the line end", async () => {
    const xs = [72, 300, 380];
    const { markdown } = await convert(
      makePdf({
        pages: [
          [
            ...para(740),
            ...row(700, ["Category", "2022", "2023"], xs),
            ...row(686, ["Housing and utilities", "1,204", "1,310"], xs),
            ...row(672, ["Local govern-", "880", "905"], xs),
            ...row(658, ["ment services"], xs),
            ...row(644, ["Transport", "410", "433"], xs),
            ...row(630, ["Health", "275", "301"], xs),
            ...para(590),
          ],
        ],
      }),
    );
    // Each value stays on the line of its label, not in a paragraph of its column.
    expect(markdown).toMatch(/Transport[^\n]*410[^\n]*433/);
    expect(markdown).toMatch(/Local govern[^\n]*880[^\n]*905/);
    expect(markdown).not.toContain("2022 1,204 880");
  });

  it("keeps a table whose cells end in a lower-case letter and a minus sign", async () => {
    const xs = [72, 200, 280];
    const { markdown } = await convert(
      makePdf({
        pages: [
          [
            ...para(740),
            ...row(700, ["Region", "Units", "Rating"], xs),
            ...row(686, ["East", "10", "bbb-"], xs),
            ...row(672, ["West", "15", "a-"], xs),
            ...row(658, ["North", "0", "bb"], xs),
            ...para(620),
          ],
        ],
      }),
    );
    expect(markdown).toMatch(/\| East\s*\| 10\s*\| bbb-\s*\|/);
    expect(markdown).toMatch(/\| West\s*\| 15\s*\| a-\s*\|/);
  });
});

describe("word lists in columns", () => {
  const words = [
    "abbey", "acorn", "adder", "aisle", "alder", "amber", "anvil", "apple",
    "bacon", "badge", "basil", "beech", "birch", "bison", "blaze", "bloom",
    "cabin", "cairn", "candy", "cedar", "chalk", "charm", "cliff", "cloud",
  ];

  it("a three-column alphabetical word list is not a table", async () => {
    const page = [0, 1, 2].flatMap((c) => column([72, 200, 330][c] as number, words.slice(c * 8, c * 8 + 8)));
    const { markdown } = await convert(makePdf({ pages: [page] }));
    expect(markdown).not.toContain("| ---");
    // Each column is read down, in order.
    for (const word of words) expect(markdown).toContain(word);
    expect(markdown.indexOf("apple")).toBeLessThan(markdown.indexOf("bacon"));
    expect(markdown.indexOf("bloom")).toBeLessThan(markdown.indexOf("cabin"));
  });

  it("a table of abbreviations and their words, both in order, is still a table", async () => {
    // Each column is alphabetical, but the second does not carry on from the foot of the first
    // ("mm" then "centimetre"), so this is not one list set in columns.
    const rows = [
      ["cm", "centimetre"], ["ft", "foot"], ["g", "gram"], ["in", "inch"], ["kg", "kilogram"],
      ["km", "kilometre"], ["l", "litre"], ["m", "metre"], ["mm", "millimetre"],
    ];
    const page = [...para(740), ...rows.flatMap((cells, i) => row(700 - i * 14, cells, [72, 200])), ...para(540)];
    const { markdown } = await convert(makePdf({ pages: [page] }));
    expect(markdown).toMatch(/\| cm\s*\| centimetre\s*\|/);
    expect(markdown).toMatch(/\| mm\s*\| millimetre\s*\|/);
  });

  it("a table sorted by its first column only is still a table", async () => {
    const rows = [
      ["Anna", "Surveyor"], ["Bruno", "Clerk"], ["Carla", "Archivist"],
      ["Dmitri", "Baker"], ["Elena", "Driver"], ["Farid", "Cook"], ["Greta", "Nurse"],
    ];
    const page = rows.flatMap((cells, i) => row(700 - i * 14, cells, [72, 200]));
    const { markdown } = await convert(makePdf({ pages: [page] }));
    expect(markdown).toContain("| Anna");
    expect(markdown).toContain("| Greta");
  });
});
