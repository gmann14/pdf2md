# Generated fixtures

`generated.ts` builds PDFs whose right answer is known, because the code that places the text also knows the reading order, the table grid, the list items and the code lines. Each fixture has `name`, `pdf`, `readingOrder` and `truth` (only the `StructureTruth` fields it has an answer for).

The fixtures only supply PDFs and answers. The scores and floors live in the metric items (EV-11 to EV-14, EV-18, EV-31). Always pass `fixture.pdf.slice()` to `convert`.

`makePdf` writes Latin-1 bytes. Do not put a character outside Latin-1 in a fixture string. Use `"\u0095"` for the bullet.

## What the converter does with each fixture today

Measured with the prototype metrics of EV-11 to EV-14. Update a row when a converter fix changes it.

| Fixture | Result today | Floor test lives in | Passes today |
|---|---|---|---|
| `two-columns` | word NID 1.0000 | EV-11 | yes |
| `three-columns` | word NID 0.6160; only 2 of 3 column starts found in order | EV-11 | no. The three columns are interleaved. New finding, for Part 6 (reading order) |
| `borderless-table` | one table, TEDS 1.0000, `cellF1` 1 | EV-12 | yes |
| `headings-by-size` | title F1 1, levels 1, 2, 3, 2 exactly | EV-18 | yes |
| `nested-list` | `listItemF1` 0. The four bullets come out as one item (`- Fruit • Apple • Pear • Veg`) and the three numbered steps come out as one heading (`## 3. Wash 4. Chop 5. Cook`) | EV-13 | no. New finding, for Part 5 (lists). Not investigated further |
| `code-block` | fenced, but the indentation is lost: `codeLineExact` 0.5 | EV-14 | no. New finding, for Part 5 (code) |

## Fixtures that needed the PRE-1 builder options

| Fixture | Built with | Used by | Result today |
|---|---|---|---|
| `ruled-table` | `rules`: the borderless table with cell borders drawn | EV-12 | converts to the same one table as `borderless-table` (not scored yet) |
| `footnotes` | `rise` and a smaller `size`: superscript markers after two body lines, footnote text at the page foot | EV-31 | each marker comes out as its own paragraph above its line, and both footnotes run together on one line (not scored yet) |
| `outline` | `outline`: the `headings-by-size` page with bookmarks for the same four headings, nested by level | EV-18 | same headings as `headings-by-size` (not scored yet) |
| `custom-encoding` | `makeRawPdf`: a Type 3 font (glyphs are filled boxes) with a `/ToUnicode` map, including one code that maps to the two letters "fi" | E-36b | PDF.js reads it through the map and `convert` returns the Unicode text, with "fi" as two letters (checked in `eval-fixtures.test.ts`) |

Not built yet, because their metric items are not built: `running-headers` (EV-16) and `hyphenated-lines` (EV-15).
