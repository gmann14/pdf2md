/** The public address of the site. Used for canonical links, the sitemap, Open Graph and JSON-LD. */
export const DEFAULT_SITE_URL = "https://getpdf2md.com";

/**
 * Turns the NEXT_PUBLIC_SITE_URL setting into an origin with no trailing slash.
 * A missing, blank or invalid value gives the default, so a bad setting cannot
 * put a broken address into every page.
 */
export function resolveSiteUrl(raw: string | undefined): string {
  const value = raw?.trim();
  if (!value) return DEFAULT_SITE_URL;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" && url.protocol !== "http:") return DEFAULT_SITE_URL;
    return url.origin;
  } catch {
    return DEFAULT_SITE_URL;
  }
}

// Next.js replaces this exact expression at build time, so keep it written out in full.
export const SITE_URL = resolveSiteUrl(process.env.NEXT_PUBLIC_SITE_URL);
