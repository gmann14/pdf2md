// @vitest-environment node

import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makePdf, reportPages } from "./testing/make-pdf.js";

const pkgDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const corpus = resolve(pkgDir, "../../test-corpus");
const bitcoin = join(corpus, "real-pdfs/whitepaper-bitcoin.pdf"); // 9 pages
const simple = join(corpus, "simple-report.pdf");
const notPdf = join(corpus, "invalid-not-a-pdf.pdf");
const headerFooter = join(corpus, "fixtures/header-footer-numbers.pdf"); // 5 pages

/** Builds the real CLI (dist/bin/pdf2md.js) into a temp folder that carries the package.json. */
describe("pdf2md CLI (built binary)", () => {
  let dir = "";
  let bin = "";
  let partialPdf = "";

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "pdf2md-cli-"));
    writeFileSync(join(dir, "package.json"), readFileSync(join(pkgDir, "package.json")));
    symlinkSync(join(pkgDir, "node_modules"), join(dir, "node_modules"), "dir");
    const tsc = join(pkgDir, "node_modules/typescript/bin/tsc");
    execFileSync(process.execPath, [tsc, "-p", join(pkgDir, "tsconfig.json"), "--outDir", join(dir, "dist")]);
    bin = join(dir, "dist/bin/pdf2md.js");
    partialPdf = join(dir, "partial.pdf");
    writeFileSync(partialPdf, makePdf({ pages: reportPages(3), brokenPages: [2] }));
  }, 300_000);

  afterAll(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  function cli(args: string[], input?: Buffer) {
    const res = spawnSync(process.execPath, [bin, ...args], { cwd: dir, input, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    return { code: res.status, stdout: res.stdout, stderr: res.stderr };
  }

  it("--help lists every option", () => {
    const { code, stdout } = cli(["--help"]);
    expect(code).toBe(0);
    for (const flag of [
      "--pages",
      "-o, --out",
      "--output",
      "--chunk-by",
      "--max-tokens",
      "--yaml",
      "--no-metadata",
      "--max-size",
      "-q, --quiet",
      "-v, --version",
      "-h, --help",
      "stdin",
      "directory",
    ]) {
      expect(stdout, flag).toContain(flag);
    }
    expect(stdout).toContain("0 success, 2 partial");
  });

  it("--version prints the package version", () => {
    const version = (JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8")) as { version: string }).version;
    for (const flag of ["--version", "-v"]) {
      const { code, stdout } = cli([flag]);
      expect(code).toBe(0);
      expect(stdout.trim()).toBe(version);
    }
  });

  it("prints Markdown for one file and exits 0", () => {
    const { code, stdout } = cli([bitcoin]);
    expect(code).toBe(0);
    expect(stdout).toContain("Bitcoin");
    expect(stdout.startsWith("---")).toBe(false);
  });

  it("--pages selects pages, including the last N", () => {
    const all = cli(["--output", "json", bitcoin]);
    const allPages = JSON.parse(all.stdout).stats.pageCount as number;
    expect(allPages).toBe(9);

    const first = cli(["--pages", "1", headerFooter]);
    expect(first.code).toBe(0);
    expect(first.stdout).toContain("Section 1 overview");
    expect(first.stdout).not.toContain("Section 2 overview");
    expect(first.stdout).not.toContain("Example Annual Report");

    const listed = cli(["--pages", "2-3,5", headerFooter]);
    expect(listed.stdout).toMatch(/Section 2 overview[\s\S]*Section 3 overview[\s\S]*Section 5 overview/);
    expect(listed.stdout).not.toContain("Section 4 overview");

    const last = cli(["--pages", "-2", headerFooter]);
    expect(last.stdout).toContain("Section 4 overview");
    expect(last.stdout).toContain("Section 5 overview");
    expect(last.stdout).not.toContain("Section 3 overview");
  });

  it("rejects a malformed --pages before reading the file", () => {
    const { code, stderr } = cli(["--pages", "5-2", bitcoin]);
    expect(code).toBe(1);
    expect(stderr).toMatch(/Invalid page range/);
  });

  it("-o/--out writes to a file", () => {
    const outFile = join(dir, "out/single.md");
    const { code, stdout } = cli(["-o", outFile, simple]);
    expect(code).toBe(0);
    expect(stdout).toBe("");
    expect(readFileSync(outFile, "utf8").length).toBeGreaterThan(0);

    const intoDir = join(dir, "out-dir") + "/";
    expect(cli(["--out", intoDir, simple]).code).toBe(0);
    expect(existsSync(join(intoDir, "simple-report.md"))).toBe(true);
  });

  it("reads the PDF from stdin with -", () => {
    const { code, stdout } = cli(["-"], readFileSync(simple));
    expect(code).toBe(0);
    expect(stdout).toBe(cli([simple]).stdout);
  });

  it("converts several files or a directory into --out", () => {
    const inputDir = join(dir, "inputs");
    mkdirSync(inputDir);
    copyFileSync(simple, join(inputDir, "a.pdf"));
    copyFileSync(headerFooter, join(inputDir, "b.PDF"));
    writeFileSync(join(inputDir, "notes.txt"), "not a pdf");

    const outDir = join(dir, "batch-dir");
    const fromDir = cli(["--out", outDir, inputDir]);
    expect(fromDir.code).toBe(0);
    expect(readdirSync(outDir).sort()).toEqual(["a.md", "b.md"]);
    expect(readFileSync(join(outDir, "b.md"), "utf8")).toContain("Section 1 overview");

    const outFiles = join(dir, "batch-files");
    const fromFiles = cli(["--out", outFiles, "--output", "json", simple, headerFooter]);
    expect(fromFiles.code).toBe(0);
    expect(readdirSync(outFiles).sort()).toEqual(["header-footer-numbers.json", "simple-report.json"]);

    const noOut = cli([simple, headerFooter]);
    expect(noOut.code).toBe(1);
    expect(noOut.stderr).toContain("--out");
  });

  it("--yaml prepends front matter and --no-metadata drops metadata from JSON", () => {
    const yaml = cli(["--yaml", bitcoin]);
    expect(yaml.stdout.startsWith("---\n")).toBe(true);

    const withMeta = JSON.parse(cli(["--output", "json", bitcoin]).stdout);
    expect(withMeta.metadata?.pdfVersion).toBeDefined();
    const noMeta = JSON.parse(cli(["--output", "json", "--no-metadata", bitcoin]).stdout);
    expect(noMeta.metadata).toBeUndefined();

    expect(cli(["--yaml", "--no-metadata", bitcoin]).code).toBe(1);
  });

  it("--max-size fails larger files with exit 1", () => {
    const tooSmall = cli(["--max-size", "1KB", bitcoin]);
    expect(tooSmall.code).toBe(1);
    expect(tooSmall.stderr).toContain("exceeds");
    expect(cli(["--max-size", "15MB", bitcoin]).code).toBe(0);
    expect(cli(["--max-size", "lots", bitcoin]).code).toBe(1);
  });

  it("--chunk-by and --max-tokens give JSON chunks", () => {
    const result = JSON.parse(cli(["--chunk-by", "token", "--max-tokens", "200", bitcoin]).stdout);
    expect(result.chunks.length).toBeGreaterThan(1);
  });

  it("exits 2 on a partial result and --quiet hides its warnings", () => {
    const loud = cli([partialPdf]);
    expect(loud.code).toBe(2);
    expect(loud.stdout).toContain("Body text for page 1 ");
    expect(loud.stderr).toContain("[warning] Failed to extract page 2");

    const quiet = cli(["--quiet", partialPdf]);
    expect(quiet.code).toBe(2);
    expect(quiet.stderr).toBe("");

    const batch = cli(["-q", "--out", join(dir, "batch-partial"), simple, partialPdf]);
    expect(batch.code).toBe(2);
  });

  it("exits 1 on a failure, a missing file and an unknown option", () => {
    const bad = cli([notPdf]);
    expect(bad.code).toBe(1);
    expect(bad.stderr).toContain("[error]");
    expect(bad.stdout).toBe("");

    expect(cli([join(dir, "missing.pdf")]).code).toBe(1);
    expect(cli(["--frobnicate", simple]).code).toBe(1);
    expect(cli([]).code).toBe(1);

    // In a batch, one failure makes the exit code 1 but the other files are still written.
    const outDir = join(dir, "batch-fail");
    const batch = cli(["-q", "--out", outDir, notPdf, simple]);
    expect(batch.code).toBe(1);
    expect(readdirSync(outDir)).toEqual(["simple-report.md"]);
  });

  it("refuses an oversized file from its size, before reading it", () => {
    // A sparse 5 GB file: reading it would fail (or take minutes); a size check refuses it at once.
    const huge = join(dir, "huge.pdf");
    writeFileSync(huge, "");
    truncateSync(huge, 5 * 1024 ** 3);
    const { code, stderr } = cli(["--max-size", "1MB", huge]);
    expect(code).toBe(1);
    expect(stderr).toContain("[error] File size (5120MB) exceeds the 1MB limit.");
    expect(stderr).not.toContain("Error reading");

    const batch = cli(["-q", "--max-size", "1MB", "--out", join(dir, "batch-huge"), huge, simple]);
    expect(batch.code).toBe(1);
    expect(batch.stderr).toContain("exceeds the 1MB limit");
    expect(readdirSync(join(dir, "batch-huge"))).toEqual(["simple-report.md"]);
  });

  it("stops reading oversized stdin early", async () => {
    const limit = 1024 * 1024;
    const offered = 512 * 1024 * 1024; // far more than the limit
    const chunk = Buffer.alloc(64 * 1024, 0x20);
    const child = spawn(process.execPath, [bin, "--max-size", String(limit), "-"], { cwd: dir });
    let stderr = "";
    child.stderr.on("data", (d: Buffer) => (stderr += d.toString()));
    child.stdin.on("error", () => {}); // EPIPE once the CLI stops reading
    const exited = new Promise<number | null>((res) => child.on("close", (code) => res(code)));

    let written = 0;
    let open = true;
    child.on("close", () => (open = false));
    while (open && written < offered) {
      const ok = child.stdin.write(chunk);
      written += chunk.length;
      if (!ok) {
        await new Promise<void>((res) => {
          const done = () => res();
          child.stdin.once("drain", done);
          child.once("close", done);
        });
      }
    }
    child.stdin.destroy();

    expect(await exited).toBe(1);
    expect(stderr).toContain("exceeds the 1MB limit");
    // Pipe buffers hold a little more than the limit; nowhere near all of it.
    expect(written).toBeLessThan(64 * 1024 * 1024);
  });

  it("still converts a file and stdin within --max-size", () => {
    expect(cli(["--max-size", "15MB", simple]).code).toBe(0);
    const fromStdin = cli(["--max-size", "15MB", "-"], readFileSync(simple));
    expect(fromStdin.code).toBe(0);
    expect(fromStdin.stdout).toBe(cli([simple]).stdout);
  });

  it("refuses to write the output over the input file (AP-1)", () => {
    const input = join(dir, "ap1-input.pdf");
    copyFileSync(simple, input);
    const before = readFileSync(input);

    const { code, stdout, stderr } = cli([input, "-o", input]);

    expect(code).not.toBe(0);
    expect(stdout).toBe("");
    expect(stderr).toMatch(/refusing to overwrite the input file/i);
    expect(readFileSync(input).equals(before)).toBe(true);
  });

  it("refuses when --out reaches the input through a symlink (AP-1)", () => {
    const input = join(dir, "ap1-real.pdf");
    const link = join(dir, "ap1-link.md");
    copyFileSync(simple, input);
    symlinkSync(input, link);
    const before = readFileSync(input);

    const { code, stderr } = cli([input, "-o", link]);

    expect(code).not.toBe(0);
    expect(stderr).toMatch(/refusing to overwrite the input file/i);
    expect(readFileSync(input).equals(before)).toBe(true);
  });

  it("leaves no temporary file behind after a normal write (AP-1)", () => {
    const outDir = join(dir, "ap1-out");
    mkdirSync(outDir);
    const { code } = cli([simple, "-o", join(outDir, "report.md")]);
    expect(code).toBe(0);
    expect(readdirSync(outDir)).toEqual(["report.md"]);
    expect(readFileSync(join(outDir, "report.md"), "utf8")).toContain("# Annual Report 2025");
  });

  it("still converts a batch into the folder that holds the inputs (AP-1)", () => {
    const folder = join(dir, "ap1-batch");
    mkdirSync(folder);
    copyFileSync(simple, join(folder, "a.pdf"));
    const { code } = cli([join(folder, "a.pdf"), join(folder, "b.pdf"), "--out", folder]);
    // b.pdf does not exist, so the run fails, but a.pdf is converted beside itself.
    expect(code).toBe(1);
    expect(readdirSync(folder).sort()).toEqual(["a.md", "a.pdf"]);
  });
});
