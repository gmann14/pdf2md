import { test, expect } from "@playwright/test";
import fs from "fs";
import path from "path";

const CORPUS = path.resolve(__dirname, "../../../test-corpus");

test.describe("pdf2md — content security policy", () => {
  // WEB W-29: the policy must not break the app. Any blocked request shows up as a console error.
  test("happy path: convert, preview, compare and download without breaking the policy", async ({ page }) => {
    const violations: string[] = [];
    page.on("console", (message) => {
      if (/content security policy/i.test(message.text())) violations.push(message.text());
    });

    await page.goto("/");
    const policy = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute("content");
    expect(policy).toContain("object-src 'none'");
    expect(policy).toContain("connect-src 'self'");

    await page.locator('input[type="file"]').setInputFiles({
      name: "simple-report.pdf",
      mimeType: "application/pdf",
      buffer: fs.readFileSync(path.join(CORPUS, "simple-report.pdf")),
    });
    await expect(page.getByRole("status").filter({ hasText: "Converted" })).toBeVisible({ timeout: 30_000 });

    await page.getByRole("button", { name: "Preview", exact: true }).click();
    await page.getByRole("button", { name: "Compare" }).click();
    await expect(page.getByRole("region", { name: /original pdf preview/i })).toBeVisible();
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: /download as markdown file/i }).click();
    await download;

    expect(violations).toEqual([]);
  });

  // WEB W-29: a script that is not in the page's hash list must not run.
  test("edge: an inline script added at run time is blocked", async ({ page }) => {
    await page.goto("/");
    const ran = await page.evaluate(() => {
      const script = document.createElement("script");
      script.textContent = "window.__cspProbe = 1";
      document.head.appendChild(script);
      return (window as unknown as { __cspProbe?: number }).__cspProbe;
    });
    expect(ran).toBeUndefined();
  });
});
