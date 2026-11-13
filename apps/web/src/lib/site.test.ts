import { describe, expect, it } from "vitest";
import { DEFAULT_SITE_URL, SITE_URL, resolveSiteUrl } from "./site";

describe("SITE_URL", () => {
  // WEB W-5: the canonical, sitemap, Open Graph and JSON-LD addresses all come from this one constant.
  it("is the custom domain by default", () => {
    expect(new URL(SITE_URL).host).toBe("getpdf2md.com");
  });
});

describe("resolveSiteUrl", () => {
  it("uses the custom domain when nothing is set", () => {
    expect(resolveSiteUrl(undefined)).toBe(DEFAULT_SITE_URL);
    expect(DEFAULT_SITE_URL).toBe("https://getpdf2md.com");
  });

  it("uses the default for empty or blank values", () => {
    expect(resolveSiteUrl("")).toBe(DEFAULT_SITE_URL);
    expect(resolveSiteUrl("   ")).toBe(DEFAULT_SITE_URL);
  });

  it("accepts an override and removes trailing slashes", () => {
    expect(resolveSiteUrl("https://staging.example.com")).toBe("https://staging.example.com");
    expect(resolveSiteUrl(" https://staging.example.com/ ")).toBe("https://staging.example.com");
  });

  it("falls back to the default for a value that is not an http(s) address", () => {
    expect(resolveSiteUrl("not a url")).toBe(DEFAULT_SITE_URL);
    expect(resolveSiteUrl("javascript:alert(1)")).toBe(DEFAULT_SITE_URL);
    expect(resolveSiteUrl("ftp://example.com")).toBe(DEFAULT_SITE_URL);
  });

  it("keeps only the origin, so page links stay well formed", () => {
    expect(resolveSiteUrl("https://example.com/some/path?x=1#top")).toBe("https://example.com");
  });
});
