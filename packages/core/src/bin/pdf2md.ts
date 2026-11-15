#!/usr/bin/env node

import { fstatSync } from "node:fs";
import { chmod, mkdir, readFile, readdir, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join, resolve, sep } from "node:path";
import { convert, oversizedResult } from "../converter.js";
import { validatePageRange } from "../pages.js";
import type { ConversionResult, ConvertOptions } from "../types.js";

/** Exit codes: every file converted, some converted with warnings, or a failure. */
const EXIT_SUCCESS = 0;
const EXIT_FAILURE = 1;
const EXIT_PARTIAL = 2;

const USAGE = [
  "Usage: pdf2md [options] <file.pdf | directory | -> [more files...]",
  "",
  "Converts PDFs to Markdown. With one input, prints to stdout unless --out is",
  "given. '-' reads the PDF from stdin. With several inputs or a directory",
  "(its *.pdf files), writes one .md (or .json) file per PDF into --out <dir>.",
  "",
  "Options:",
  "  --pages <range>               Pages to convert: 1-5,9 or -3 (the last 3 pages)",
  "  -o, --out <file|dir>          Write to a file, or into a directory",
  "  --output markdown|json        Write Markdown (default) or the JSON conversion result",
  "  --chunk-by page|heading|token Split JSON output into chunks (implies --output json)",
  "  --max-tokens <count>          Approximate token budget for --chunk-by token",
  "  --yaml                        Prepend PDF metadata as YAML front matter",
  "  --no-metadata                 Leave PDF metadata out of the JSON result",
  "  --max-size <size>             Fail on larger files: bytes, or e.g. 15MB, 500KB (default: no limit)",
  "  -q, --quiet                   Do not print warnings to stderr (errors still print)",
  "  -v, --version                 Print the version",
  "  -h, --help                    Show this help",
  "",
  "Exit codes: 0 success, 2 partial (converted with warnings), 1 failure.",
].join("\n");

interface CliConfig {
  inputs: string[];
  out?: string;
  quiet: boolean;
  options: ConvertOptions;
}

/** Thrown for bad arguments; main() prints it with the usage text. */
class UsageError extends Error {}

function parseSize(value: string): number {
  const match = /^(\d+(?:\.\d+)?)\s*(b|kb|mb|gb)?$/i.exec(value.trim());
  if (!match) throw new UsageError(`--max-size must be a size such as 15MB, 500KB or 1048576, not "${value}"`);
  const units: Record<string, number> = { b: 1, kb: 1024, mb: 1024 ** 2, gb: 1024 ** 3 };
  const bytes = Number(match[1]) * units[(match[2] ?? "b").toLowerCase()];
  if (!Number.isFinite(bytes) || bytes <= 0) throw new UsageError("--max-size must be greater than 0");
  return Math.floor(bytes);
}

function parseArgs(argv: string[]): CliConfig | "help" | "version" {
  const config: CliConfig = { inputs: [], quiet: false, options: { includeMetadata: true } };
  const value = (i: number, flag: string): string => {
    const next = argv[i + 1];
    if (next === undefined) throw new UsageError(`${flag} needs a value`);
    return next;
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    switch (arg) {
      case "-h":
      case "--help":
        return "help";
      case "-v":
      case "--version":
        return "version";
      case "--pages": {
        const range = value(i++, arg);
        try {
          validatePageRange(range);
        } catch (err) {
          throw new UsageError(err instanceof Error ? err.message : "Invalid page range");
        }
        config.options.pages = range;
        break;
      }
      case "-o":
      case "--out":
        config.out = value(i++, arg);
        break;
      case "--output": {
        const format = value(i++, arg);
        if (format !== "markdown" && format !== "json") {
          throw new UsageError("--output must be either 'markdown' or 'json'");
        }
        config.options.outputFormat = format;
        break;
      }
      case "--chunk-by": {
        const chunkBy = value(i++, arg);
        if (chunkBy !== "page" && chunkBy !== "heading" && chunkBy !== "token") {
          throw new UsageError("--chunk-by must be one of: page, heading, token");
        }
        config.options.chunkBy = chunkBy;
        break;
      }
      case "--max-tokens": {
        const tokens = Number(value(i++, arg));
        if (!Number.isInteger(tokens) || tokens <= 0) {
          throw new UsageError("--max-tokens must be a positive integer");
        }
        config.options.maxTokensPerChunk = tokens;
        break;
      }
      case "--yaml":
        config.options.yamlFrontMatter = true;
        break;
      case "--no-metadata":
        config.options.includeMetadata = false;
        break;
      case "--max-size":
        config.options.maxFileSizeBytes = parseSize(value(i++, arg));
        break;
      case "-q":
      case "--quiet":
        config.quiet = true;
        break;
      default:
        if (arg !== "-" && arg.startsWith("-")) throw new UsageError(`Unknown option: ${arg}`);
        config.inputs.push(arg);
    }
  }

  if (config.inputs.length === 0) throw new UsageError("Missing PDF file path");
  if (config.inputs.includes("-") && config.inputs.length > 1) {
    throw new UsageError("'-' (stdin) cannot be combined with other inputs");
  }
  if (config.options.yamlFrontMatter && config.options.includeMetadata === false) {
    throw new UsageError("--yaml needs the metadata; drop --no-metadata");
  }
  if (config.options.chunkBy) config.options.outputFormat = "json";
  return config;
}

async function readVersion(): Promise<string> {
  // dist/bin/pdf2md.js -> package.json
  const pkg: unknown = JSON.parse(await readFile(new URL("../../package.json", import.meta.url), "utf8"));
  const version = typeof pkg === "object" && pkg !== null ? (pkg as { version?: unknown }).version : undefined;
  return typeof version === "string" ? version : "unknown";
}

/**
 * Read all of stdin, or stop as soon as more than `limit` bytes have arrived
 * (returns the count so far, without keeping the excess).
 */
async function readStdin(limit: number): Promise<{ bytes: Uint8Array } | { tooLarge: number }> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of process.stdin) {
    const buf = typeof chunk === "string" ? Buffer.from(chunk) : (chunk as Buffer);
    total += buf.length;
    if (total > limit) {
      process.stdin.destroy();
      return { tooLarge: total };
    }
    chunks.push(buf);
  }
  return { bytes: new Uint8Array(Buffer.concat(chunks)) };
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

/** Expand directory inputs to their *.pdf files (not recursive), sorted. */
async function expandInputs(inputs: string[]): Promise<{ files: string[]; batch: boolean }> {
  const files: string[] = [];
  let sawDirectory = false;
  for (const input of inputs) {
    if (input !== "-" && (await isDirectory(input))) {
      sawDirectory = true;
      const entries = await readdir(input);
      files.push(
        ...entries
          .filter((name) => extname(name).toLowerCase() === ".pdf")
          .sort()
          .map((name) => join(input, name)),
      );
    } else {
      files.push(input);
    }
  }
  return { files, batch: sawDirectory || inputs.length > 1 };
}

function render(result: ConversionResult, options: ConvertOptions): string {
  return options.outputFormat === "json" ? JSON.stringify(result, null, 2) + "\n" : result.markdown;
}

function report(result: ConversionResult, quiet: boolean, label: string): void {
  for (const msg of result.messages) {
    if (quiet && msg.severity !== "error") continue;
    console.error(`${label}[${msg.severity}] ${msg.message}`);
  }
}

function exitCodeFor(result: ConversionResult): number {
  if (result.status === "failed") return EXIT_FAILURE;
  return result.status === "partial" ? EXIT_PARTIAL : EXIT_SUCCESS;
}

/**
 * True when the input and the target are the same file on disk. `stat` follows
 * symlinks, and comparing device and inode also catches hard links. A missing
 * file is never the same. The input "-" is stdin, which a shell redirect
 * (`pdf2md - < in.pdf`) makes a file on disk like any other.
 */
async function sameFile(input: string, target: string): Promise<boolean> {
  try {
    // BigInt stats keep every digit of the inode. They also matter for stdin: in Node 20 to 24
    // a plain `fstatSync(0)` on a shell pipe stops the module loader from following symlinks
    // afterwards, and PDF.js then fails to load from a pnpm or linked install.
    const first = input === "-" ? fstatSync(0, { bigint: true }) : await stat(input, { bigint: true });
    if (input === "-" && !first.isFile()) return false;
    const second = await stat(target, { bigint: true });
    return first.dev === second.dev && first.ino === second.ino;
  } catch {
    return false;
  }
}

/** The first input that `target` would overwrite, if any. Stdin is reported by the name of the target. */
async function overwrittenInput(inputs: string[], target: string): Promise<string | undefined> {
  for (const input of inputs) {
    if (await sameFile(input, target)) return input === "-" ? target : input;
  }
  return undefined;
}

function refuseOverwrite(input: string): number {
  console.error(`Refusing to overwrite the input file ${input}. Choose a different --out.`);
  return EXIT_FAILURE;
}

function hasCode(err: unknown, ...codes: string[]): boolean {
  return err instanceof Error && codes.includes((err as NodeJS.ErrnoException).code ?? "");
}

/** Writes to a temporary file in the same folder, then renames it, so a crash never leaves half a file. */
async function writeOutput(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  // Write through a symlink to the file it names, as a plain write does, so the link is kept.
  const final = await realpath(path).catch(() => path);
  const existing = await stat(final).catch(() => undefined);
  // A device or a pipe (/dev/null, /dev/stdout) cannot be replaced by a rename: write straight to it.
  if (existing !== undefined && !existing.isFile()) {
    await writeFile(final, text);
    return;
  }
  // A short name of its own: the output name plus a suffix can pass the file-name length limit.
  const tmp = join(dirname(final), `.pdf2md-${process.pid}.tmp`);
  try {
    await writeFile(tmp, text);
    // The new file takes the place of the old one, so it keeps the old permission bits.
    if (existing !== undefined) await chmod(tmp, existing.mode & 0o7777);
    await rename(tmp, final);
  } catch (err) {
    await rm(tmp, { force: true });
    // No right to add a file to the folder, but the output file itself may be writable.
    if (existing !== undefined && hasCode(err, "EACCES", "EPERM")) {
      await writeFile(final, text);
      return;
    }
    throw err;
  }
}

/** One output file name per input in a directory, without collisions. */
function outputName(file: string, ext: string, used: Set<string>): string {
  const stem = basename(file, extname(file)) || "document";
  let name = `${stem}${ext}`;
  for (let n = 2; used.has(name); n++) name = `${stem}-${n}${ext}`;
  used.add(name);
  return name;
}

async function convertOne(
  file: string,
  config: CliConfig,
): Promise<{ result: ConversionResult } | { error: string }> {
  // The CLI runs in Node, where core has no size limit unless --max-size is given.
  const limit = config.options.maxFileSizeBytes ?? Infinity;
  let bytes: Uint8Array;
  try {
    if (file === "-") {
      const read = await readStdin(limit);
      if ("tooLarge" in read) return { result: oversizedResult(read.tooLarge, limit, undefined, true) };
      bytes = read.bytes;
    } else {
      // Refuse an oversized file from its size, before reading it into memory.
      const { size } = await stat(resolve(file));
      if (size > limit) return { result: oversizedResult(size, limit) };
      bytes = new Uint8Array(await readFile(resolve(file)));
    }
  } catch (err) {
    return { error: `Error reading ${file === "-" ? "stdin" : file}: ${err instanceof Error ? err.message : "Unknown error"}` };
  }
  return { result: await convert(bytes, config.options) };
}

async function run(config: CliConfig): Promise<number> {
  const { files, batch } = await expandInputs(config.inputs);
  const ext = config.options.outputFormat === "json" ? ".json" : ".md";

  if (!batch) {
    const file = files[0];
    let target: string | undefined;
    if (config.out !== undefined) {
      const intoDir = config.out.endsWith("/") || config.out.endsWith(sep) || (await isDirectory(config.out));
      target = intoDir ? join(config.out, outputName(file === "-" ? "stdin" : file, ext, new Set())) : config.out;
      const clash = await overwrittenInput([file], target);
      if (clash !== undefined) return refuseOverwrite(clash);
    }
    const converted = await convertOne(file, config);
    if ("error" in converted) {
      console.error(converted.error);
      return EXIT_FAILURE;
    }
    const { result } = converted;
    report(result, config.quiet, "");
    if (result.status === "failed") return EXIT_FAILURE;
    const text = render(result, config.options);
    if (target === undefined) {
      process.stdout.write(text);
    } else {
      await writeOutput(target, text);
    }
    return exitCodeFor(result);
  }

  if (config.out === undefined) {
    console.error("Several inputs need --out <dir> for the converted files.");
    return EXIT_FAILURE;
  }
  if (files.length === 0) {
    console.error("No PDF files found.");
    return EXIT_FAILURE;
  }

  let exitCode = EXIT_SUCCESS;
  const used = new Set<string>();
  for (const file of files) {
    const converted = await convertOne(file, config);
    if ("error" in converted) {
      console.error(converted.error);
      exitCode = EXIT_FAILURE;
      continue;
    }
    const { result } = converted;
    report(result, config.quiet, `${file}: `);
    const code = exitCodeFor(result);
    if (code === EXIT_FAILURE) exitCode = EXIT_FAILURE;
    else if (code === EXIT_PARTIAL && exitCode === EXIT_SUCCESS) exitCode = EXIT_PARTIAL;
    if (result.status === "failed") continue;
    const target = join(config.out, outputName(file, ext, used));
    const clash = await overwrittenInput(files, target);
    if (clash !== undefined) {
      refuseOverwrite(clash);
      exitCode = EXIT_FAILURE;
      continue;
    }
    await writeOutput(target, render(result, config.options));
    if (!config.quiet) console.error(`${file} -> ${target}`);
  }
  return exitCode;
}

async function main(): Promise<void> {
  let parsed: CliConfig | "help" | "version";
  try {
    parsed = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(err instanceof Error ? err.message : "Invalid arguments");
    console.error(USAGE);
    process.exitCode = EXIT_FAILURE;
    return;
  }

  if (parsed === "help") {
    console.log(USAGE);
    return;
  }
  if (parsed === "version") {
    console.log(await readVersion());
    return;
  }

  try {
    process.exitCode = await run(parsed);
  } catch (err) {
    console.error(`Error: ${err instanceof Error ? err.message : "Unknown error"}`);
    process.exitCode = EXIT_FAILURE;
  }
}

void main();
