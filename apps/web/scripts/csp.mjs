import { createHash } from "node:crypto";

/** The only hosts the page may send anything to, apart from itself. */
const TELEMETRY_HOSTS = ["https://plausible.io", "https://*.sentry.io"];

const SHARED = {
  "default-src": ["'self'"],
  "connect-src": ["'self'", ...TELEMETRY_HOSTS],
  "img-src": ["'self'", "data:", "blob:"],
  "font-src": ["'self'", "data:"],
  "style-src": ["'self'", "'unsafe-inline'"],
  "worker-src": ["'self'", "blob:"],
  "object-src": ["'none'"],
  "base-uri": ["'self'"],
  "form-action": ["'self'"],
};

const SCRIPT_SOURCES = ["'self'", "https://plausible.io"];

function serialise(directives) {
  return Object.entries(directives)
    .map(([name, values]) => `${name} ${values.join(" ")}`)
    .join("; ");
}

/** Policy for the response header. It cannot list per-page hashes, so it allows inline scripts. */
export function headerPolicy() {
  return serialise({
    ...SHARED,
    "script-src": [...SCRIPT_SOURCES, "'unsafe-inline'"],
    "frame-ancestors": ["'none'"],
  });
}

const SCRIPT_TAG = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;

/** One CSP hash source for every inline script that the browser would run. */
export function inlineScriptHashes(html) {
  const hashes = new Set();
  for (const [, attributes, body] of html.matchAll(SCRIPT_TAG)) {
    if (/\bsrc\s*=/i.test(attributes)) continue;
    if (/\btype\s*=\s*["']application\/(ld\+)?json["']/i.test(attributes)) continue;
    if (body === "") continue;
    hashes.add(`'sha256-${createHash("sha256").update(body, "utf8").digest("base64")}'`);
  }
  return [...hashes];
}

/** Policy for one built page: the shared rules plus the hashes of that page's inline scripts. */
export function pagePolicy(html) {
  return serialise({ ...SHARED, "script-src": [...SCRIPT_SOURCES, ...inlineScriptHashes(html)] });
}

const CSP_META = /<meta http-equiv="Content-Security-Policy"[^>]*>/i;

/** Returns the page with a CSP <meta> tag placed before anything that can load or run. */
export function addCspMeta(html) {
  const clean = html.replace(CSP_META, "");
  const tag = `<meta http-equiv="Content-Security-Policy" content="${pagePolicy(clean)}"/>`;
  const afterCharset = clean.replace(/<meta charset="utf-8"\s*\/?>/i, (charset) => `${charset}${tag}`);
  if (afterCharset !== clean) return afterCharset;
  const afterHead = clean.replace(/<head(\s[^>]*)?>/i, (head) => `${head}${tag}`);
  if (afterHead === clean) throw new Error("addCspMeta: the page has no <head>");
  return afterHead;
}
