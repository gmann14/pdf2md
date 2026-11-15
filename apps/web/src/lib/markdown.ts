import MarkdownIt from "markdown-it";

// html: false means raw HTML in the Markdown is shown as text, never parsed.
// markdown-it's own link check already refuses javascript:, vbscript:, file: and most data: targets.
const md = new MarkdownIt({ html: false, linkify: false, typographer: false });

// No images in previews: a remote image would be fetched from a third party.
md.disable("image");

const defaultLinkOpen =
  md.renderer.rules.link_open ??
  ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options));

md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
  const href = tokens[idx].attrGet("href") ?? "";
  // A target that starts with // also names another site (it borrows the scheme of this page).
  if (/^(https?:|\/\/)/i.test(href)) {
    tokens[idx].attrSet("target", "_blank");
    tokens[idx].attrSet("rel", "noopener noreferrer");
  }
  return defaultLinkOpen(tokens, idx, options, env, self);
};

/** Renders Markdown that came from an untrusted document to HTML that is safe to insert. */
export function renderMarkdown(markdown: string): string {
  return md.render(markdown);
}
