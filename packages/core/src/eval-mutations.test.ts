// @vitest-environment node
import { describe, expect, it } from "vitest";
import { structureProblems, truthFromMarkdown } from "../../../eval/gate";
import { STRUCTURE_MUTATIONS, TEXT_MUTATIONS, type MutationContext } from "../../../eval/mutations";

export const SAMPLE_MD = [
  "# Annual Report",
  "This report covers the work of the Harbour Trust during the year and sets out the accounts.[^1]",
  "## Income and Spending",
  "Income rose because mooring fees were raised in April and two new berths were let.",
  "| Item | 2025 | 2026 |\n| --- | --- | --- |\n| Mooring fees | 410 | 465 |\n| Grants | 120 | 90 |\n| Repairs | 75 | 132 |",
  "### Repairs to the East Quay",
  "The repairs were done in three stages:",
  "1. Survey the quay wall\n   - Divers checked the footings\n   - Engineers measured the lean\n2. Replace the fenders\n3. Resurface the deck",
  "## Booking Script",
  "The booking office uses this script to price a stay:",
  "```python\ndef price(nights, rate):\n    total = nights * rate\n    if nights > 6:\n        total = total * 0.9\n    return total\n```",
  "See the [harbour bylaws](https://example.org/bylaws) for the full list of charges.",
  "[^1]: The accounts were audited by Finch and Co in March.",
].join("\n\n");

const ctx: MutationContext = { seed: 7, furnitureLines: ["Harbour Trust Annual Report"] };

// Remove a name when the item in brackets builds the metric that catches it.
const PENDING = new Set([
  "break-table-columns", // EV-12
  "shuffle-table-cells", // EV-12
  "rotate-heading-levels", // EV-18
  "swap-headings-and-body", // EV-18
  "lower-case-headings", // EV-18
  "strip-code-fences", // EV-14
  "de-indent-code", // EV-14
  "flatten-lists", // EV-13
  "move-footnotes-into-body", // EV-31
]);

describe("mutations", () => {
  for (const [name, mutate] of Object.entries({ ...TEXT_MUTATIONS, ...STRUCTURE_MUTATIONS })) {
    it(`${name} gives the same output for the same input and seed`, () => {
      expect(mutate([SAMPLE_MD], ctx)).toEqual(mutate([SAMPLE_MD], ctx));
    });
  }
  for (const [name, mutate] of Object.entries(STRUCTURE_MUTATIONS)) {
    it(`${name} changes the sample`, () => {
      expect(mutate([SAMPLE_MD], ctx).join("\n\n")).not.toBe(SAMPLE_MD);
    });
  }
});

describe("mutation suite: structure gates", () => {
  const truth = truthFromMarkdown(SAMPLE_MD);

  it("reports no problem for the clean sample", () => {
    expect(structureProblems(truth, SAMPLE_MD)).toEqual([]);
  });

  for (const [name, mutate] of Object.entries(STRUCTURE_MUTATIONS)) {
    const run = PENDING.has(name) ? it.fails : it;
    run(`catches ${name}`, () => {
      const damaged = mutate([SAMPLE_MD], ctx).join("\n\n");
      expect(structureProblems(truth, damaged)).not.toEqual([]);
    });
  }
});
