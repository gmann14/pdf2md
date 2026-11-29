// @vitest-environment node
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { addCspMeta, headerPolicy, inlineScriptHashes } from "../../scripts/csp.mjs";

const webDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

const PAGE = [
  '<!DOCTYPE html><html lang="en"><head><meta charSet="utf-8"/>',
  '<script src="/_next/static/chunks/main.js" async=""></script>',
  "<script>alert(1)</script>",
  '<script type="application/ld+json">{"@type":"WebApplication"}</script>',
  "</head><body><script>alert(1)</script></body></html>",
].join("");

// SHA-256 of the text "alert(1)", base64 encoded.
const ALERT_HASH = "'sha256-bhHHL3z2vDgxUt0W3dWQOrprscmda2Y5pLsLg4GF+pI='";

interface VercelHeader {
  key: string;
  value: string;
}
interface VercelConfig {
  headers?: { source: string; headers: VercelHeader[] }[];
}

describe("Content-Security-Policy for the static export", () => {
  // WEB W-29: scripts with a src and JSON-LD data blocks are not inline scripts, and a
  // repeated script needs one hash only.
  it("hashes each inline script the browser would run, and nothing else", () => {
    expect(inlineScriptHashes(PAGE)).toEqual([ALERT_HASH]);
  });

  // The meta tag only protects what comes after it, and the charset tag must stay first.
  it("writes the policy straight after the charset tag, before the first script", () => {
    const html = addCspMeta(PAGE);
    const meta = html.indexOf('<meta http-equiv="Content-Security-Policy"');
    expect(meta).toBe(html.indexOf('<meta charSet="utf-8"/>') + '<meta charSet="utf-8"/>'.length);
    expect(meta).toBeLessThan(html.indexOf("<script"));
    expect(html).toContain(`script-src 'self' https://plausible.io ${ALERT_HASH}`);
    expect(html).toContain("connect-src 'self' https://plausible.io https://*.sentry.io");
    expect(html).toContain("object-src 'none'");
    expect(html).not.toContain("'unsafe-eval'");
  });

  // The build step may run twice on the same folder (for example in a watch script).
  it("gives the same page when run twice", () => {
    expect(addCspMeta(addCspMeta(PAGE))).toBe(addCspMeta(PAGE));
  });

  // The header in vercel.json is typed by hand, so pin it to the generated policy.
  it("keeps vercel.json in step with the policy and sets the other security headers", () => {
    const config = JSON.parse(readFileSync(path.join(webDir, "vercel.json"), "utf8")) as VercelConfig;
    const rule = config.headers?.find((entry) => entry.source === "/(.*)");
    const header = (key: string) => rule?.headers.find((entry) => entry.key === key)?.value;
    expect(header("Content-Security-Policy")).toBe(headerPolicy());
    expect(headerPolicy()).toContain("frame-ancestors 'none'");
    expect(header("X-Content-Type-Options")).toBe("nosniff");
    expect(header("Referrer-Policy")).toBe("strict-origin-when-cross-origin");
    expect(header("Permissions-Policy")).toBe("camera=(), microphone=(), geolocation=()");
  });
});
