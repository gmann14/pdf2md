# @pdf2md/core

Convert PDF files to Markdown. Runs client-side in the browser or in Node.js.

## Install

```sh
npm install @pdf2md/core
```

## Library Usage

```ts
import { convert } from "@pdf2md/core";
import { readFile } from "node:fs/promises";

const buffer = await readFile("document.pdf"); // a Node Buffer works as-is
const result = await convert(buffer);

console.log(result.markdown);
console.log(result.stats); // { pageCount, wordCount, processingMs }
```

`convert()` accepts an `ArrayBuffer` or any `Uint8Array` (including a Node `Buffer`).
It copies the bytes before handing them to PDF.js, so your buffer is never detached.

CommonJS works too:

```js
const { convert } = require("@pdf2md/core");
```

### Options

```ts
const result = await convert(buffer, {
  maxPages: 10,           // Limit number of pages to convert
  pages: [1, 2, 5],       // Or "1-5,9", "-3" (last 3 pages), { offset: 10, length: 5 }
  perPage: true,          // Add result.pages: [{ pageNumber, markdown }]
  pageMarkers: "comment", // Put <!-- page N --> before each page ("none" by default)
  includeMetadata: true,  // Extract title, author, etc.
  outputFormat: "json",   // Include structured sections
  chunkBy: "heading",     // Optional: "page", "heading", or "token"
  maxTokensPerChunk: 800, // Used with chunkBy: "token"
  emphasis: false,        // Skip inline **bold**/*italic* (on by default; off is faster)
  formFields: false,      // Leave out fill-in form values ([x]/[ ] checkboxes, typed text in bold; on by default)
  maxFileSizeBytes: 15 * 1024 * 1024, // Reject bigger files ("oversized"); no limit in Node by default
  timeoutMs: 30_000,      // Give up after 30 s ("timeout")
  signal: controller.signal, // AbortSignal for cancellation
  onProgress: (progress) => {
    console.log(`${progress.stage}: page ${progress.currentPage}/${progress.totalPages}`);
  },
});
```

### Result

```ts
interface ConversionResult {
  status: "success" | "partial" | "failed";
  markdown: string;
  messages: ConversionMessage[];  // Errors and warnings
  stats: { pageCount: number; wordCount: number; processingMs: number };
  metadata?: ConversionMetadata;  // With includeMetadata: title, author, producer, pdfVersion, isTagged, …
  structured?: { sections: StructuredSection[] };
  chunks?: ConversionChunk[];
  pages?: { pageNumber: number; markdown: string }[]; // With perPage
}
```

### Page selection

`pages` takes 1-based page numbers, a range string (`"1-5,9"`, or `"-3"` for the
last 3 pages), or a 0-based `offset` (negative counts from the end) with an
optional `length`. A malformed range string returns a `failed` result. Pages out of range are skipped and duplicates
dropped; a selection with no page in range returns an empty `success` result.
Up to 10 neighbouring pages are read (not output) so running headers and
heading sizes are still detected on a one-page read. With `perPage`, joining the
non-empty `result.pages[].markdown` with a blank line gives `result.markdown`.

### Switching from @opendocsg/pdf2md

`@pdf2md/core/compat` has opendocsg's signature, so the switch is one line:

```js
const pdf2md = require("@pdf2md/core/compat"); // was require("@opendocsg/pdf2md")
const markdown = await pdf2md(fs.readFileSync("file.pdf")); // pages joined by <!-- PAGE_BREAK -->
```

See [docs/migrating-from-opendocsg.md](../../docs/migrating-from-opendocsg.md)
for the differences.

## CLI Usage

```sh
npx @pdf2md/core document.pdf > output.md
npx @pdf2md/core --pages 1-5,9 document.pdf          # or --pages -3 for the last 3 pages
npx @pdf2md/core -o output.md document.pdf
cat document.pdf | npx @pdf2md/core - > output.md    # read from stdin
npx @pdf2md/core --out converted/ reports/*.pdf      # several files or a directory
npx @pdf2md/core --output json --chunk-by heading document.pdf > output.json
npx @pdf2md/core --output json --chunk-by token --max-tokens 800 document.pdf > chunks.json
```

| Option | Meaning |
| --- | --- |
| `--pages <range>` | Pages to convert: `1-5,9`, or `-3` for the last 3 |
| `-o, --out <file\|dir>` | Write to a file, or into a directory (required for several inputs) |
| `--output markdown\|json` | Markdown (default) or the full JSON conversion result |
| `--chunk-by page\|heading\|token` | Split JSON output into chunks |
| `--max-tokens <count>` | Token budget for `--chunk-by token` |
| `--yaml` | Prepend PDF metadata as YAML front matter |
| `--no-metadata` | Leave metadata out of the JSON result |
| `--max-size <size>` | Fail on larger files (`15MB`, `500KB` or bytes); no limit by default |
| `-q, --quiet` | No warnings on stderr (errors still print) |
| `-v, --version` | Print the version |

Prints to stdout unless `--out` is given. Warnings and errors go to stderr.
The tool refuses to overwrite an input file, including through a symlink or a
hard link, and writes each output file through a temporary file and a rename, so
a crash never leaves a half-written file.
A symlink at an output path is replaced by the new file; the file it pointed at
is not touched.
Exit codes: `0` success, `2` partial (converted with warnings), `1` failure.

## Conversion Pipeline

1. Parse PDF via PDF.js (Web Worker in browser, legacy build in Node.js)
2. Extract text items with position/font metadata per page
3. Extract link annotations per page
4. Detect and strip repeated headers/footers
5. Detect and fix multi-column reading order (per-page gap analysis)
6. Build font size histogram → heading detection (H1-H6)
7. Detect code fonts via subset font behavior analysis
8. Group text into blocks by vertical proximity
9. Classify blocks: heading (font size + bold + section numbers + ALL CAPS), list-item, paragraph
10. Detect tables (column alignment) and code blocks (monospace + syntax patterns)
11. Match link annotations to text by bounding box overlap
12. Apply bold/italic from font name heuristics
13. Text cleanup: ligature repair, control chars, special spaces
14. Assemble Markdown output with proper formatting

## Limits

- No file size limit in Node.js by default; browsers default to 15 MB
  (`MAX_FILE_SIZE`), because PDF.js uses 5-10x the file size in memory. Set
  `maxFileSizeBytes` to change either (`Infinity` for no limit).
- `convert()` does not reject: errors come back as a `failed` result with a
  `ConversionCode` (`oversized`, `timeout`, `cancelled`, `parse_failed`, …).
- No OCR support (scanned/image-based PDFs return an error)
- Password-protected PDFs are not supported
- Some maths fonts have a wrong character map inside the PDF (for example `=`
  stored as `D`). pdf2md cannot repair them; it warns (`garbled_text`) when a
  page uses one of the known fonts (MathTime) and shows none of `= + ( )`.

## License

MIT
