import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConversionResult } from "@pdf2md/core/types";
import { OutputPane } from "./OutputPane";

vi.mock("@/lib/telemetry", () => ({ trackOutputAction: vi.fn() }));
vi.mock("./PdfPreview", () => ({ PdfPreview: () => null }));

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  act(() => {
    root?.unmount();
  });
  root = null;
  container?.remove();
  container = null;
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function resultWith(markdown: string): ConversionResult {
  return {
    status: "success",
    markdown,
    messages: [],
    stats: { pageCount: 1, wordCount: 3, processingMs: 1 },
  };
}

async function renderPane(markdown: string): Promise<HTMLDivElement> {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  const file = new File([new Uint8Array([37, 80, 68, 70])], "sample.pdf", {
    type: "application/pdf",
  });
  await act(async () => {
    root?.render(
      <OutputPane result={resultWith(markdown)} fileName="sample.pdf" file={file} onReset={() => {}} />,
    );
  });
  return container;
}

function buttonByText(scope: HTMLElement, text: string): HTMLButtonElement {
  const button = [...scope.querySelectorAll("button")].find(
    (candidate) => candidate.textContent?.trim() === text,
  );
  if (!button) throw new Error(`"${text}" button not rendered`);
  return button;
}

async function renderPreview(markdown: string): Promise<HTMLElement> {
  const scope = await renderPane(markdown);
  await act(async () => {
    buttonByText(scope, "Preview").click();
  });
  const section = scope.querySelector<HTMLElement>('section[aria-label="Markdown output"]');
  if (!section) throw new Error("Markdown output section not rendered");
  return section;
}

/** Lists every node or attribute in the preview that could run script or load a remote resource. */
function scriptCapableNodes(scope: HTMLElement): string[] {
  const found: string[] = [];
  for (const element of scope.querySelectorAll("*")) {
    const tag = element.tagName.toLowerCase();
    if (["script", "iframe", "object", "embed", "img", "svg", "style", "link", "form"].includes(tag)) {
      found.push(`<${tag}>`);
    }
    for (const attribute of element.getAttributeNames()) {
      if (attribute.startsWith("on") || attribute === "style" || attribute === "srcdoc") {
        found.push(`${tag}[${attribute}]`);
      }
      const value = element.getAttribute(attribute) ?? "";
      if (/^\s*(javascript|vbscript|data):/i.test(value)) {
        found.push(`${tag}[${attribute}="${value}"]`);
      }
    }
  }
  return found;
}

describe("OutputPane preview", () => {
  // WEB W-1: a quote in a link target must not close the href attribute and start new ones.
  it("does not let a link target add attributes to the rendered link", async () => {
    const preview = await renderPreview(
      'See [the appendix](x" onmouseover="window.__xss=1" style="display:block;position:fixed;inset:0) for details.',
    );
    expect(scriptCapableNodes(preview)).toEqual([]);
  });

  // WEB W-1: script URLs must never become a clickable link.
  it("does not render javascript: links", async () => {
    const preview = await renderPreview("[click me](javascript:window.__xss2=1)");
    expect(scriptCapableNodes(preview)).toEqual([]);
    expect(preview.textContent).toContain("click me");
  });

  // Guard: passes today and must keep passing after the parser is swapped in.
  // Images are off on purpose: a remote image in a preview would tell a third party that the document was opened.
  it("shows raw HTML and image syntax from the PDF as text, never as elements", async () => {
    const preview = await renderPreview(
      '<img src=x onerror="window.__xss3=1">\n\n<script>window.__xss4=1</script>\n\n![pixel](https://example.com/p.png)',
    );
    expect(scriptCapableNodes(preview)).toEqual([]);
    expect(preview.textContent).toContain("onerror");
  });

  // WEB W-17: the preview must show what a Markdown reader would show.
  it("renders tables, headings after a text line, and fenced code", async () => {
    const preview = await renderPreview(
      "intro line\n# Title\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n```js\nconst a = 1;\n```\n",
    );
    expect(preview.querySelector("table td")?.textContent).toBe("1");
    expect(preview.querySelector("h1")?.textContent).toBe("Title");
    expect(preview.textContent).toContain("intro line");
    expect(preview.querySelector("pre code")?.textContent).toContain("const a = 1;");
  });

  // Only web links open a new tab; in-page and site links stay where they are.
  it("opens http links in a new tab and keeps # and / links in the same tab", async () => {
    const preview = await renderPreview("[web](https://example.com) [here](#top) [site](/blog)");
    const links = [...preview.querySelectorAll("a")];
    expect(links).toHaveLength(3);
    expect(links[0].getAttribute("target")).toBe("_blank");
    expect(links[0].getAttribute("rel")).toBe("noopener noreferrer");
    expect(links[1].hasAttribute("target")).toBe(false);
    expect(links[2].hasAttribute("target")).toBe(false);
  });

  // A target that starts with // names another site, so it must not replace the app in this tab.
  it("opens protocol-relative links in a new tab, like other links to another site", async () => {
    const preview = await renderPreview("[other site](//example.com/page)");
    const link = preview.querySelector("a");
    expect(link?.getAttribute("href")).toBe("//example.com/page");
    expect(link?.getAttribute("target")).toBe("_blank");
    expect(link?.getAttribute("rel")).toBe("noopener noreferrer");
  });
});
