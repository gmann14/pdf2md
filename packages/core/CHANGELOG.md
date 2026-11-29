# Changelog

All notable changes to `@pdf2md/core`. Versions follow [semver](https://semver.org/);
before 1.0, a minor version can change the Markdown output.

## 0.4.0 (unreleased)

The default Markdown output changes in this release: it now contains `**bold**`
and `*italic*`, and several fixes change which text, numbers and links appear.
Pin `0.3.x` if you diff or snapshot pdf2md output.

### Added

- **Inline bold and italic.** Runs set in a bold or italic font (read from the
  PDF's real font names) are wrapped in `**…**` and `*…*`, with punctuation kept
  outside the markers and nested spans for mixed styles. Every marker is placed
  where CommonMark can render it, so no literal `*` shows up. Headings and lines
  that are bold throughout get no markers. Turn it off with `emphasis: false`,
  which is also faster (it skips reading each page's fonts).
- **Node `Buffer` input.** `convert()` accepts an `ArrayBuffer` or any
  `Uint8Array`, including a Node `Buffer` from `fs.readFile`. The bytes are
  copied first, so the caller's buffer is never detached.
- **CommonJS.** `require("@pdf2md/core")` works alongside `import`.
- **Page selection.** `pages` (an array or a range string such as `"1-5,9"`)
  converts only those pages, reading the nearby pages it needs for header and
  footer detection. `perPage` returns one Markdown string per page, and
  `pageMarkers: "comment"` adds a page comment before each page. Metadata gains creator, producer,
  pdfVersion, modificationDate, isEncrypted, isTagged and hasTextLayer.
- **`maxFileSizeBytes` and `timeoutMs` options.** Both return a failed result
  instead of throwing.
- **`getPdfInfo()`, `resolvePageSelection()` and `validatePageRange()`.**
- **`garbled_text` warning and `pageStatus`.** A page whose text is mostly unreadable
  symbols (a font with no usable character map: 20 or more characters, 30% or more
  of them U+FFFD, private use or control codes) is reported as `garbled`. The
  result gets `pageStatus` (one entry per selected page, only when some page is
  not plain text) and the status is `partial`. This is the first part of page
  status; scanned, mixed and blank pages are not detected yet.
- **`@pdf2md/core/compat`.** A drop-in for `@opendocsg/pdf2md`'s default export.
  See `docs/migrating-from-opendocsg.md`.
- **CLI.** `--pages`, `-o/--out`, stdin (`-`), directory batch mode, `--yaml`,
  `--no-metadata`, `--max-size`, `--quiet`, `--version`, and exit codes 0
  (success), 2 (usage) and 1 (conversion failed). `--max-size` is checked
  before a file is read and while stdin is read.

### Changed

- **Output change: running-head stripping is per copy.** Text that matches a running head or footer
  but sits elsewhere on the page (a byline under the title, a masthead on page 1) is kept; only copies
  at the same place on at least three pages (two in a document of up to five pages) are stripped. The
  count is not a share of the pages, so the footer of a few landscape pages in a long report still goes.
  On the tracked corpus this restores the
  title-page text of two PDFs and a Chinese text that a one-character running head had been deleting.
- **Output change:** Tables with drawn borders are read from their borders. The
  converter reads the lines each page draws, builds a grid of cells from them,
  and puts the page's text in the cells, so wrapped cells, empty columns and
  merged cells keep their place (the Arduino pin tables, the NIST framework
  tables and the W-4 withholding tables are tables now, not plain text). Grids
  that look like forms, diagrams, boxed titles or half-ruled tables are left to
  the text detector. In a cell, a raised footnote mark or a subscript stays with
  its word ("Sales1", not "1 Sales", and no extra row), a heading that reads up
  the page goes in the column it is drawn in, and rules drawn by an annotation
  are read where the annotation sits. A ruled column with more than 1,000 wide
  gaps in its text is left to the text detector without a slow pairwise check.
  A page with more than 5,000 drawn paths is not searched and
  gets a `table_fallback` warning, so such a file's status is now `partial`.
  Each page's drawing is now read on every conversion, which costs time: the 28
  tracked PDFs took about 13 s before and about 21 s after (best of five runs on
  a busy machine; `emphasis: false` no longer skips the read).
- **Output change:** Private-use characters from symbol fonts are mapped to real
  characters; bracket pieces are dropped; others become U+FFFD and are reported.
- **Output change:** Mathematical alphanumeric letters are written as plain
  letters; ε in CMMI fonts is read; maths pages in MathTime fonts with no
  `= + ( )` get a warning.
- **Output change:** Characters with no Unicode mapping are written as U+FFFD and
  reported with a `garbled_text` warning; digits in fonts with suffixed glyph
  names are read. A glyph the font keeps at a white-space code (tab, line feed,
  carriage return) never reaches the text layer; it is put back from the page's
  drawing operations (`2 .6` is `23.6` again in the census tables). One that
  cannot be placed is reported with the count, the pages and what it is.
- **No file-size limit in Node.** It was 15 MB everywhere. Browsers still
  default to 15 MB, and the web app passes it explicitly.
- **`convert()` no longer rejects** on errors after the PDF is loaded; it
  returns a failed result.
- **Table-of-contents lines** become `- title — page` list items without dot
  leaders. Long leaders elsewhere collapse to `…`, and headings broken at a
  hyphen are joined back together.
- **Code blocks come from real monospace fonts.** URLs, date-format labels and
  captions or formulas in ordinary fonts are no longer fenced.
- **Output change:** code blocks keep indentation and column spacing. Each line
  is indented by its x position relative to the block's left edge, and wide
  gaps inside a line of monospace text are kept (ASCII boxes, trailing comments).
- **Output change:** list labels such as `a)` and `[3]` are kept; `12)` keeps
  its bracket; initials (`J. K. Rowling`) and text after a bullet (`A. Smith`,
  `1. First`) are no longer removed as a second marker.
- **Output change:** a leading minus sign or dash without a space after it
  (`-5.2%`, `--` comments) is no longer a bullet, and `* item` is a bullet.
  An em dash never starts a list item.
- **Output change:** blocks of two or more lines in a monospace font are fenced
  as code unless they read as sentences, in a document whose body font is not
  monospace. A single line is fenced when it starts with a shell prompt.
- **Output change:** aligned code in a monospace font is fenced, not turned into
  a table, and a dash-marked line of monospace code is not a list item. A
  table typed in a monospace font inside a proportional document is now fenced
  with its columns aligned.
- **Table cells.** A lone `$ € £ ¥` joins the number after it and a lone `%`
  the number before it. Rows with fewer cells are kept, tables split by a gap
  are joined, empty columns are dropped, and `|` inside a cell is escaped.
- **Output change:** single-character Chinese, Japanese and Korean items are no
  longer removed as repeated headers (the Chinese UDHR file had lost 81
  characters), and Kangxi radical code points are written as ordinary
  characters. Spaces between Chinese characters are not yet closed (TX-10
  step 2 waits for TX-6).
- **Output change:** Running text set in columns is no longer written as a
  table, and alphabetical word lists set in columns are not either. Each
  column is read down as its own paragraph, one after the other, so two-column
  papers no longer have their lines interleaved. A table with a column of
  numbers stays a table even when a label is hyphenated at the line end, and
  so does a table whose columns are each in alphabetical order but do not run
  on from one to the next (abbreviations beside their words).
- **Output change:** characters from the PDF that Markdown would act on are
  now backslash-escaped where they would otherwise act: `*`, `_`, `` ` ``, `~~`,
  `<` before a tag, `&` before an entity, `[` and `]` in links, and `#`, `>`,
  `-`, `+`, `1.` or a rule at the start of a paragraph or list item. Text such as
  `<EOS>`, `__init__` or `> 50%` now renders as typed, and `<script>` in a PDF no
  longer reaches the output as live HTML. Ordinary prose, `my_var`, `2 * 3`
  and `AT&T` stay as they are.
- **Output change:** the same escaping now applies inside table cells, for
  tables found from their columns and tables read from drawn rules. A footnote
  star in a cell (`*882`) or a tag (`<draft>`) is written so that it renders as
  typed, and a `|` in a cell is escaped once.
- **Output change:** formula lines are no longer turned into list items,
  headings or emphasis, and a display equation is kept in one paragraph. A line
  that holds an operator (`=`, `+`, `∑`, `→` and similar) and at most one word
  is read as maths. Its lines stay together, the pieces of a stacked fraction are
  written in reading order, and an equation set apart from the prose around it
  is its own paragraph. Nothing is added to the text: there is no LaTeX and no
  `$` wrapper. Code in a monospace font, and prose with an equals sign, are left alone.
- **Output change:** Column layout is decided per page; a page's output no
  longer depends on which pages are selected. A page counts as two columns when
  both columns are mostly full lines of prose (or one is and the other holds a
  figure or table). Pages that fail this are read as one column in documents of
  five or more pages. A page of a long paper or report that the old
  whole-document vote read straight across is now read down each column.
  A page where one side is mostly rows of bare numbers is a table with a wide
  gap, not two columns of prose, and is read across in such documents, so each
  row keeps its label and its numbers.
- **Output change:** Two-column pages with gutters narrower than 20 points are
  now read column by column. The gutter must be at least one body font size
  wide (never under 6 points), each line counts its widest gap, and a
  three-column page takes its most common gutter. Pages of conference papers
  set in 9 or 10 point type that were read straight across now read down each
  column.
- `--help` prints to stdout.
- **Output change:** Line-end hyphens are kept in suspended and compound words
  (`low- and middle-income`, `state-of-the-art`). Hyphens inside link text and
  tables are no longer removed. Split words with a typesetter's hyphen are
  still joined. A hyphen at a line end is also kept when the document spells the
  same compound with a hyphen elsewhere. The repair now runs where lines are joined, not on the finished
  Markdown, so `rejoinHyphenatedWords` is gone. A break inside a compound whose
  next piece has a hyphen of its own (`proof-` then `of-work`) keeps both
  hyphens instead of giving `proofof-work`. That rule now needs a link word
  (`of`, `to`, `than`), so `learn-` then `ing-based` is `learning-based`. A
  hyphen after one letter, a digit or capitals stays (`p-value`, `152-layer`,
  `COVID-related`), and link text keeps a hyphen that its target has.

### Security

- A crafted line of digits after a section number (for example `3.` followed by 30 digits and a
  word) could hang heading detection for seconds to hours. The section-number pattern now has no
  nested repeat and a bounded length.
- **Output change:** Filled form fields are written (values in bold, checkboxes
  as `[x]` and `[ ]`); turn off with `formFields: false`. The text typed into a
  fill-in field and the state of a checkbox are read from the form, not the page
  text. Radio buttons are written only when the file states the button's value.
- **Output change:** Drawn forms: caption and answer in one box are written as
  "Caption: answer"; drawn checkboxes are written as `- [ ]` / `- [x]`. A box
  with a small caption over a larger answer becomes one line, a caption over an
  empty box stays a line of its own, and a small stroked square with a label to
  its right becomes a list item (a tick drawn as a letter inside it makes it
  `[x]`). Ticks drawn as lines, boxes filled with a colour, fields drawn as an
  underline and radio buttons drawn as circles are not read.

### Fixed

- Two fractions side by side in a formula are written left to right. They came
  out right to left when anything followed them on the line, such as an
  equation number. A formula made of thousands of fractions, or a line with
  one very long run of letters, no longer takes cubic or quadratic time.
- A bare URL followed by an escaped character (`https://x.org/<id>`,
  `https://x.org/data*`) is linked without the backslash of the escape. The
  backslash used to end up inside the link and break it.
- A `*` that opens the text of a list item (`1. * marks a required field`) is
  escaped, so it is not read as a second list marker.
- A list item that is a short equation (`• n = 120`, `2. x = 5`) stays a list
  item. It was read as a formula: the bullet was printed as text and numbered
  items ran together in one paragraph. A line that opens with a hyphen or a
  middle dot can still be a formula.
- A line that starts with a dash and a very long run of spaces no longer takes
  quadratic time to classify (the bullet pattern backtracked in its lookahead).
- A monospace table that the PDF draws column by column keeps each row on one
  line of its code block. Every cell used to land on a line of its own.
- A block with a web address and one very long token no longer takes quadratic
  time in the code check.
- **CLI never overwrites its input.** `pdf2md in.pdf -o in.pdf` now stops with
  exit 1 and leaves the PDF untouched. The check follows symlinks and hard links.
  Output files are written to a temporary file and renamed into place, so a crash
  leaves the old file or the new one, never half of one.
  A PDF redirected into stdin (`pdf2md - -o in.pdf < in.pdf`) is protected too.
  The rename keeps the old file's permission bits. `/dev/stdout`, `/dev/stderr`
  and character devices such as `/dev/null` are written directly when named
  with `--out`.
- **CLI never writes through a symlink.** A link at the output path, for example
  one planted in a shared `--out` folder, is replaced by the new file. The file it
  pointed at is left alone. Before, the Markdown was written into that file.
- **Body-size bold headings.** A line set in a real bold font at about the body
  size (read from the PDF's font names) is a heading, split from the paragraph
  under it, as in CDC and government reports. Bold table rows, small bold
  labels, bold monospace code, numbered list items ending in "or"/"and", and
  loosely spaced bold paragraphs are not. A heading wrapped onto two lines is
  kept as one.
- **Heading levels follow the document.** Levels come from the font sizes a
  document uses for headings and, under them, from the bold styles in use, so a
  report's sections are H2 and subsections H3 instead of one level too deep. A
  masthead above the title takes no level.
- **Pages printed sideways.** A page whose text mostly runs up or down the
  page (a wide table turned to fit a portrait page) is read in its own reading
  frame, so its rows and columns come out as a table and the years down its
  side are kept. A line of four or more numbers in the bottom band is a table
  row, not a page number, and is no longer stripped.
- **Contents entries at a page's edge keep their page number.** A number on
  a page's last (or first) line that sits beside text and lines up with the
  page numbers above it is a contents entry, not a running page number.
- **Footnotes and references keep their numbers.** Bibliography entries keep
  their `[n]` label, footnote labels and contents-page numbers inside the
  header/footer bands are no longer removed as page numbers, raised footnote
  numbers stay on the line they label, and a numbered URL footnote is no longer
  put in a code fence.
- **Header/footer label checks stay near-linear** on crafted PDFs with many
  repeated strings.
- **Tables keep their rows.** A row with one cell more or fewer than the rest
  of a detected table, or with a stray `. .` leader fragment, is kept instead
  of dropped.
- **Tables whose rows are set apart.** Rows padded further apart than lines of
  text, which used to come out as one paragraph per row, are joined into one
  table when their cells line up in columns. A label cell that covers several
  rows and a row label that wraps above and below its values stay in one row.
  Two columns of prose, code, subscripts and lines that carry links stay text.
- **Chapter running heads are not headings.** A body-size line at the top or
  bottom of 3 or more pages that shares its line with the page number
  ("Chapter 3. Functions 25") is text, not a heading on every page. Titles
  that only start alike ("Article 4", "Article 12") stay headings.
- **Table-row joining stays linear** on crafted pages with thousands of
  row-like lines.
- **Bulleted lists are not read as tables.** Symbol and Wingdings bullets map
  to Unicode bullets, and a table whose first column is only bullet markers is
  rejected.
- **Two-column pages read column by column.** Narrow column gaps, sidebars and
  footnotes are handled, and a full-width table under two text columns stays
  one table.
- **Running headers are stripped only where they repeat at the same height**
  across pages, so a one-page read keeps a line that merely opens several
  nearby pages, and body text near the page edge is kept.
- **Links only on their own page.** A link annotation now links text on the
  page that carries it, not text at the same position on other pages.
  Consecutive runs with the same URL form one link.
- **Header and footer stripping stays in the page bands.** Repeated text is
  removed only inside the top and bottom bands of each page, so body numbers
  (table cells, table-of-contents page numbers) are no longer dropped.
- **Run joining.** Text runs that touch on the same line (a word split by a
  font change, punctuation drawn separately) are joined without a stray space,
  so `services .` becomes `services.`.
- **Cancellation always settles.** Aborting the `signal` at any stage, even
  after the last page is read, returns the `cancelled` result instead of
  leaving `convert()` pending.
- **Linear-time text handling.** Long runs of punctuation or `[` in the text
  no longer make conversion take quadratic time.
- PDF.js logs errors only, so its warnings no longer reach the CLI's stdout.
- **Faster emphasis detection.** Bold and italic fonts are found in one pass
  over the text items instead of one pass per font; output is unchanged.

### Development

- **Ruling lines (internal).** `rulings.ts` reads the horizontal and vertical lines a page
  draws (stroked lines, rectangle edges and thin filled rectangles) from the PDF.js
  operator list. First step of ruled tables; the Markdown output does not change yet.
- **Table grids (internal).** `buildGrids` turns ruling lines into grids of cells: it snaps and
  joins lines, adds missing outer sides, merges cells where a line is missing, and rejects
  boxes and underlines. No Markdown output change yet.
- **Text-fidelity eval.** `pnpm test:fidelity` compares the output with the
  PDF.js text layer of each corpus PDF (word and number recall, link precision,
  spacing before punctuation, malformed or unrendered emphasis) and fails if
  any PDF falls below the committed baseline.
- **Head-to-head harness.** `pnpm compare:opendocsg` scores pdf2md and
  `@opendocsg/pdf2md` on the same PDFs.
- **Benchmark.** `pnpm bench` reports per-file median time and peak memory.
- **Reference tests.** `pnpm test:reference` runs hand-written checks on pages
  of public-domain PDFs.
- **Heading check.** `pnpm check:headings` lists every heading for the whole
  corpus with counts of likely-wrong ones (level skips, long, sentence-like,
  repeated), and `--diff` compares two snapshots.
- **Generated fixtures with a known answer.** `eval/fixtures/generated.ts` builds
  ten PDFs (columns, tables with and without borders, headings with and without
  bookmarks, lists, code, footnotes, a Type 3 font with its own character map)
  together with the right answer for each, for the reading-order, table, list and
  code metrics. No output change.
- **Reading-order metrics.** `eval/metrics/text.ts` adds NID (normalised indel
  distance) and block Kendall tau. The fidelity ratchet now stores `pageOrderNid`
  (mean word NID per page) for every tracked PDF and fails if it drops by more
  than 0.01. The shuffle-blocks and interleave-two-columns mutations are caught.
  No output change.
- **Table metrics.** `eval/metrics/tables.ts` reads GFM tables with `markdown-it`
  and scores them: TEDS (and TEDS-S), cell F1 and table detection F1. The
  structure gate uses them, so the break-table-columns and shuffle-table-cells
  mutations are caught. The validity ratchet gains `one-column-table` and
  `mostly-empty-table` (both 0 on every tracked PDF today). The `ruled-table` and
  `borderless-table` fixtures have floors. No output change.
