// @vitest-environment node
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { findClaims } from "../../../eval/claims";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const scorecardPath = path.join(rootDir, "eval/scorecard.json");

interface Source {
  script: string;
  commit: string;
  date: string;
  hardware: string;
}
interface ScoreNumber {
  id: number;
  name: string;
  today: string | null;
  targetA: string;
  targetB: string;
  status: "not-run" | "measured";
  source: Source | null;
}
interface Claim {
  id: string;
  text: string;
  /** Superlative phrases (lower case) that this claim, once proved, allows on public pages. */
  allows: string[];
  proven: boolean;
  evidence: Source | null;
}
interface Scorecard {
  updated: string;
  numbers: ScoreNumber[];
  claims: Claim[];
}

function readScorecard(): Scorecard {
  if (!existsSync(scorecardPath)) {
    throw new Error("eval/scorecard.json is missing. BM-1 creates it.");
  }
  return JSON.parse(readFileSync(scorecardPath, "utf8")) as Scorecard;
}

function isCompleteSource(source: Source | null): boolean {
  return (
    source !== null &&
    [source.script, source.commit, source.date, source.hardware].every(
      (value) => typeof value === "string" && value.trim().length > 0,
    )
  );
}

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.(tsx?|mdx?)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) out.push(full);
  }
  return out;
}

const publicFiles = [
  path.join(rootDir, "README.md"),
  path.join(rootDir, "packages/core/README.md"),
  path.join(rootDir, "packages/mcp/README.md"),
  ...walk(path.join(rootDir, "apps/web/src")),
  // The blog posts: Markdown files that the site publishes at /blog/<slug>.
  ...walk(path.join(rootDir, "apps/web/content")),
];

/**
 * Claims that were already on a public page when the blog folder was added to the scan.
 * Each one needs a decision from the owner: reword the page, or prove the claim.
 * Never add a line here to make a new claim pass.
 */
const KNOWN_UNPROVED = ['apps/web/content/blog/how-to-convert-pdf-to-markdown.md: "fastest"'];

describe("claim scanner", () => {
  it("flags superlatives and comparisons", () => {
    expect(findClaims("The fastest PDF to Markdown converter. Better than Marker.")).toEqual([
      "fastest",
      "better than",
    ]);
  });

  it("flags a phrase split over a line break or wider white space", () => {
    // Wrapped Markdown and JSX text put a line break inside a phrase; the page still shows it.
    const text = "It is faster\nthan every other tool, the\n  only one with state of the\nart tables, and more  accurate than most.";
    expect(findClaims(text)).toEqual(["faster than", "the only", "state of the art", "more accurate than"]);
  });

  it("flags 'the best for', and still ignores a 'Best for' column heading", () => {
    expect(findClaims("pdf2md is the best for agents.")).toEqual(["best"]);
    expect(findClaims("| Tool | Best for | Browser |")).toEqual([]);
  });

  it("ignores harmless uses of the word best", () => {
    expect(findClaims("Best-effort tables. Works best with text PDFs. Best for agents.")).toEqual([]);
  });
});

describe("scorecard", () => {
  it("lists the twelve numbers, each with both targets", () => {
    const { numbers } = readScorecard();
    expect(numbers.map((n) => n.id)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    for (const n of numbers) {
      expect(n.name.length, `number ${n.id} name`).toBeGreaterThan(0);
      expect(n.targetA.length, `number ${n.id} targetA`).toBeGreaterThan(0);
      expect(n.targetB.length, `number ${n.id} targetB`).toBeGreaterThan(0);
      expect(["not-run", "measured"], `number ${n.id} status`).toContain(n.status);
    }
  });

  it("gives a script, commit, date and hardware for every measured number", () => {
    for (const n of readScorecard().numbers) {
      if (n.status === "measured") {
        expect(n.today, `number ${n.id} today`).not.toBeNull();
        expect(isCompleteSource(n.source), `number ${n.id} source`).toBe(true);
      } else {
        expect(n.today, `number ${n.id} is not run, so it has no value`).toBeNull();
      }
    }
  });

  it("gives evidence for every proven claim", () => {
    for (const claim of readScorecard().claims) {
      if (claim.proven) expect(isCompleteSource(claim.evidence), `claim ${claim.id}`).toBe(true);
    }
  });
});

describe("public copy", () => {
  it("makes no claim that the scorecard has not proved", () => {
    const allowed = new Set(
      readScorecard()
        .claims.filter((claim) => claim.proven)
        .flatMap((claim) => claim.allows.map((phrase) => phrase.toLowerCase())),
    );
    const unproved = publicFiles.flatMap((file) =>
      findClaims(readFileSync(file, "utf8"))
        .filter((phrase) => !allowed.has(phrase))
        .map((phrase) => `${path.relative(rootDir, file)}: "${phrase}"`),
    );
    expect(unproved).toEqual(KNOWN_UNPROVED);
  });

  it("reads the blog posts as well as the pages", () => {
    const names = publicFiles.map((file) => path.relative(rootDir, file));
    expect(names).toContain("README.md");
    expect(names.some((name) => name.startsWith(path.join("apps/web/src", "app")))).toBe(true);
    expect(names.filter((name) => name.startsWith(path.join("apps/web/content", "blog"))).length).toBeGreaterThan(0);
  });
});
