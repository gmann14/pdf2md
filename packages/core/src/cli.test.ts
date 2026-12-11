// @vitest-environment node

import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  closeSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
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

  // The checks below are about POSIX files: devices, links and permission bits.
  const posix = process.platform !== "win32";

  it.skipIf(!posix)("refuses when stdin is the file that --out names (AP-1)", () => {
    const input = join(dir, "ap1-stdin.pdf");
    copyFileSync(simple, input);
    const before = readFileSync(input);
    const fd = openSync(input, "r");
    let res;
    try {
      res = spawnSync(process.execPath, [bin, "-", "-o", input], { cwd: dir, stdio: [fd, "pipe", "pipe"], encoding: "utf8" });
    } finally {
      closeSync(fd);
    }

    expect(res.status).toBe(1);
    expect(res.stderr).toMatch(/refusing to overwrite the input file/i);
    expect(readFileSync(input).equals(before)).toBe(true);
  });

  // The stdin check must not disturb a normal piped run. In Node 20 to 24 a plain fstat on a
  // shell pipe did: the module loader stopped following symlinks and PDF.js failed to load.
  // `spawnSync` with `input` gives a socket, not a pipe, so this goes through a real shell
  // pipe. Vitest's NODE_PATH hides the failure, so it is cleared as in a user's shell.
  it.skipIf(!posix)("still converts a shell pipe on stdin into --out (AP-1)", () => {
    const target = join(dir, "ap1-piped.md");
    const res = spawnSync("sh", ["-c", 'cat "$1" | "$2" "$3" - -o "$4"', "sh", simple, process.execPath, bin, target], {
      cwd: dir,
      encoding: "utf8",
      env: { ...process.env, NODE_PATH: "" },
    });
    expect(res.stderr).toBe("");
    expect(res.status).toBe(0);
    expect(readFileSync(target, "utf8")).toContain("# Annual Report 2025");
  });

  it.skipIf(!posix)("still writes to a device such as /dev/null (AP-1)", () => {
    const { code, stderr } = cli([simple, "-o", "/dev/null"]);
    expect(stderr).toBe("");
    expect(code).toBe(0);

    // A link the user names that points at a device is written through and kept.
    const link = join(dir, "ap1-null-link");
    symlinkSync("/dev/null", link);
    expect(cli([simple, "-o", link]).code).toBe(0);
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(readdirSync(dir).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  // A link at the output path may have been planted by someone else in a shared folder.
  // The CLI replaces the link with the new file and never writes to the file it points at.
  it.skipIf(!posix)("replaces a symlinked output and leaves the file it points at alone (AP-1)", () => {
    const other = join(dir, "ap1-notes-real.md");
    const link = join(dir, "ap1-notes-link.md");
    writeFileSync(other, "old\n");
    symlinkSync(other, link);

    expect(cli([simple, "-o", link]).code).toBe(0);

    expect(readFileSync(other, "utf8")).toBe("old\n");
    expect(lstatSync(link).isFile()).toBe(true);
    expect(readFileSync(link, "utf8")).toContain("# Annual Report 2025");
  });

  it.skipIf(!posix)("never follows a link planted under a batch output name (AP-1)", () => {
    const folder = join(dir, "ap1-planted-in");
    const outDir = join(dir, "ap1-planted-out");
    const victim = join(dir, "ap1-victim.txt");
    mkdirSync(folder);
    mkdirSync(outDir);
    copyFileSync(simple, join(folder, "a.pdf"));
    copyFileSync(simple, join(folder, "b.pdf"));
    copyFileSync(simple, join(folder, "c.pdf"));
    writeFileSync(victim, "keep me\n");
    symlinkSync(victim, join(outDir, "a.md")); // to a file
    symlinkSync("/dev/null", join(outDir, "b.md")); // to a device
    symlinkSync(join(dir, "ap1-not-there.txt"), join(outDir, "c.md")); // dangling

    const { code } = cli([folder, "--out", outDir, "-q"]);

    expect(code).toBe(0);
    expect(readFileSync(victim, "utf8")).toBe("keep me\n");
    expect(existsSync(join(dir, "ap1-not-there.txt"))).toBe(false);
    for (const name of ["a.md", "b.md", "c.md"]) {
      expect(lstatSync(join(outDir, name)).isFile(), name).toBe(true);
      expect(readFileSync(join(outDir, name), "utf8"), name).toContain("# Annual Report 2025");
    }
    expect(readdirSync(outDir).sort()).toEqual(["a.md", "b.md", "c.md"]);
  });

  it.skipIf(!posix)("replaces a dangling symlink and does not create the file it names (AP-1)", () => {
    const missing = join(dir, "ap1-dangling-target.md");
    const link = join(dir, "ap1-dangling-link.md");
    symlinkSync(missing, link);

    expect(cli([simple, "-o", link]).code).toBe(0);

    expect(existsSync(missing)).toBe(false);
    expect(lstatSync(link).isFile()).toBe(true);
    expect(readFileSync(link, "utf8")).toContain("# Annual Report 2025");
  });

  it.skipIf(!posix)("writes to /dev/stdout whether stdout is a pipe or a file (AP-1)", () => {
    const piped = cli([simple, "-o", "/dev/stdout"]);
    expect(piped.code).toBe(0);
    expect(piped.stdout).toContain("# Annual Report 2025");

    const captured = join(dir, "ap1-stdout.md");
    const fd = openSync(captured, "w");
    let res;
    try {
      res = spawnSync(process.execPath, [bin, simple, "-o", "/dev/stdout"], { cwd: dir, stdio: ["ignore", fd, "pipe"], encoding: "utf8" });
    } finally {
      closeSync(fd);
    }
    expect(res.stderr).toBe("");
    expect(res.status).toBe(0);
    expect(readFileSync(captured, "utf8")).toContain("# Annual Report 2025");
  });

  it.skipIf(!posix)("removes its temporary file when the write fails (AP-1)", () => {
    const folder = join(dir, "ap1-failed-in");
    const outDir = join(dir, "ap1-failed-out");
    mkdirSync(folder);
    copyFileSync(simple, join(folder, "a.pdf"));
    // A folder with something in it sits where a.md should go, so the rename fails.
    mkdirSync(join(outDir, "a.md"), { recursive: true });
    writeFileSync(join(outDir, "a.md", "keep.txt"), "x");

    const { code, stderr } = cli([folder, "--out", outDir, "-q"]);

    expect(code).toBe(1);
    expect(stderr).toMatch(/^Error: /);
    expect(readdirSync(outDir)).toEqual(["a.md"]);
    expect(readdirSync(join(outDir, "a.md"))).toEqual(["keep.txt"]);
  });

  it.skipIf(!posix)("keeps the permission bits of an output file it replaces (AP-1)", () => {
    const target = join(dir, "ap1-private.md");
    writeFileSync(target, "old\n");
    chmodSync(target, 0o600);

    expect(cli([simple, "-o", target]).code).toBe(0);

    expect(statSync(target).mode & 0o777).toBe(0o600);
    expect(readFileSync(target, "utf8")).toContain("# Annual Report 2025");
  });

  it.skipIf(!posix)("converts a batch whose longest output name only just fits (AP-1)", () => {
    const folder = join(dir, "ap1-long");
    const outDir = join(dir, "ap1-long-out");
    mkdirSync(folder);
    // 248 + ".md" is 251 bytes: a legal file name, with no room for a suffix.
    const stem = "a".repeat(248);
    copyFileSync(simple, join(folder, `${stem}.pdf`));
    copyFileSync(simple, join(folder, "b.pdf"));

    const { code } = cli([folder, "--out", outDir]);

    expect(code).toBe(0);
    expect(readdirSync(outDir).sort()).toEqual([`${stem}.md`, "b.md"]);
  });

  // Writing into the old file in place would break the promise that a crash never leaves
  // half a file, so the CLI stops with a clear message and leaves the file as it was.
  it.skipIf(!posix || process.getuid?.() === 0)("leaves the old file alone when it cannot add a file to the folder (AP-1)", () => {
    const folder = join(dir, "ap1-locked");
    mkdirSync(folder);
    const target = join(folder, "report.md");
    writeFileSync(target, "old\n");
    chmodSync(folder, 0o555);
    try {
      const { code, stderr } = cli([simple, "-o", target]);
      expect(code).toBe(1);
      expect(stderr).toMatch(/Cannot write .*report\.md: no permission to create a file in /);
      expect(readFileSync(target, "utf8")).toBe("old\n");
    } finally {
      chmodSync(folder, 0o755);
    }
  });
});
