#!/usr/bin/env node

import { randomBytes } from "node:crypto";
import { constants, fstatSync } from "node:fs";
import { lstat, mkdir, open, readFile, readdir, readlink, rename, rm, stat, type FileHandle } from "node:fs/promises";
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

/**
 * Standard output or standard error, when `path` is that stream under another
 * name: /dev/stdout, /dev/stderr or /dev/fd/1 while the stream is sent to a file.
 * The name is checked first (/dev/stdout is a link to fd/1 on macOS and to
 * /proc/self/fd/1 on Linux), because macOS reports its own device number for
 * files reached through /dev/fd, so comparing device and inode is not enough there.
 */
async function standardStream(path: string): Promise<NodeJS.WriteStream | undefined> {
  const names = [resolve(path)];
  try {
    names.push(resolve(dirname(path), await readlink(path)));
  } catch {
    // Not a link.
  }
  const target = await stat(path, { bigint: true }).catch(() => undefined);
  for (const stream of [process.stdout, process.stderr]) {
    if (names.includes(`/dev/fd/${stream.fd}`) || names.includes(`/proc/self/fd/${stream.fd}`)) return stream;
    try {
      const own = fstatSync(stream.fd, { bigint: true });
      if (target !== undefined && own.dev === target.dev && own.ino === target.ino) return stream;
    } catch {
      // A closed stream cannot be the target.
    }
  }
  return undefined;
}

/**
 * Opens a path the user named and returns the handle when it is a character
 * device such as /dev/null. The check is made on the open handle, never on the
 * name, so the path cannot be swapped for another file between the check and the
 * write. The open creates nothing, truncates nothing and does not wait.
 */
async function openCharacterDevice(path: string, isLink: boolean): Promise<FileHandle | undefined> {
  const noFollow = isLink ? 0 : (constants.O_NOFOLLOW ?? 0);
  let handle: FileHandle;
  try {
    handle = await open(path, constants.O_WRONLY | (constants.O_NONBLOCK ?? 0) | noFollow);
  } catch {
    return undefined;
  }
  if ((await handle.stat()).isCharacterDevice()) return handle;
  await handle.close();
  return undefined;
}

/**
 * Writes to a new temporary file in the same folder, then renames it into place,
 * so a crash never leaves half a file.
 *
 * It never writes through a symlink to another file, and never writes into an
 * existing file in place. A link at the output path may have been planted by
 * someone else in a shared folder, so the rename replaces the link itself and the
 * file it points at is left alone.
 *
 * `named` is true when the user typed this exact path (`--out file`), false when
 * the name was made from an input file name. Only a named path may be standard
 * output or a character device (/dev/stdout, /dev/null), which cannot be replaced
 * by a rename and is written to directly.
 */
async function writeOutput(path: string, text: string, named: boolean): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const existing = await lstat(path).catch(() => undefined);
  if (named && existing !== undefined) {
    const stream = await standardStream(path);
    if (stream !== undefined) {
      await new Promise<void>((done, fail) => stream.write(text, (err) => (err ? fail(err) : done())));
      return;
    }
    // This look at the name only saves opening ordinary files. The check that counts is on the handle.
    const target = existing.isSymbolicLink() ? await stat(path).catch(() => undefined) : existing;
    const device = target?.isCharacterDevice() ? await openCharacterDevice(path, existing.isSymbolicLink()) : undefined;
    if (device !== undefined) {
      try {
        await device.writeFile(text);
      } finally {
        await device.close();
      }
      return;
    }
  }
  // A short name of its own: the output name plus a suffix can pass the file-name length
  // limit. The random part means nobody can put a file or a link there first.
  const tmp = join(dirname(path), `.pdf2md-${process.pid}-${randomBytes(8).toString("hex")}.tmp`);
  let created = false;
  try {
    // "wx" fails when the name exists, so the temporary file is always a new file of ours.
    const handle = await open(tmp, "wx");
    created = true;
    try {
      await handle.writeFile(text);
      // The new file takes the place of the old one, so it keeps the old permission bits.
      if (existing?.isFile()) await handle.chmod(existing.mode & 0o7777);
    } finally {
      await handle.close();
    }
    await rename(tmp, path);
  } catch (err) {
    if (created) await rm(tmp, { force: true });
    if (!created && hasCode(err, "EACCES", "EPERM")) {
      throw new Error(`Cannot write ${path}: no permission to create a file in ${dirname(path)}`);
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
      // A name made from the input name inside --out <dir> was not typed by the user.
      await writeOutput(target, text, target === config.out);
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
    await writeOutput(target, render(result, config.options), false);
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
