// Markdown -> sanitized HTML for assistant text (F-10). marked parses (raw
// HTML passes through: model output uses <details>, <br> and tables); highlight.js
// colours code blocks; DOMPurify then enforces one policy, because model output
// is untrusted wire input — prompt injection can put anything in a message.
import { marked } from "marked";
import hljs from "highlight.js/lib/common";
import DOMPurify, { type Config } from "dompurify";

marked.use({
  gfm: true,
  breaks: true,
  renderer: {
    code({ text, lang }: { text: string; lang?: string }): string {
      const language = lang && hljs.getLanguage(lang) ? lang : undefined;
      const body = language
        ? hljs.highlight(text, { language }).value
        : hljs.highlightAuto(text).value;
      const cls = language ? ` class="hljs language-${language}"` : ' class="hljs"';
      return `<pre><code${cls}>${body}</code></pre>`;
    },
  },
});

// HTML profile only: SVG and MathML are not allowed, which removes the
// animation/foreignObject/namespace-confusion family. Form controls, template
// content, styles and document-level tags stay out on top of DOMPurify's own
// defaults; URL-bearing attributes other than href/src (srcset, formaction, ...)
// are dropped. The href/src scheme check is DOMPurify's: it strips whitespace
// and control characters before matching, so `java\nscript:` cannot slip through
// the way a trim()-based regex let it.
const PURIFY_OPTIONS: Config = {
  USE_PROFILES: { html: true },
  FORBID_TAGS: ["style", "form", "base", "link", "meta", "template"],
  FORBID_ATTR: ["srcset", "formaction", "action", "background", "dynsrc", "lowsrc"],
};

// Model-authored links open in a new tab so the SPA keeps its state.
DOMPurify.addHook("afterSanitizeAttributes", (node) => {
  if (node.tagName === "A" && node.hasAttribute("href")) {
    node.setAttribute("target", "_blank");
    node.setAttribute("rel", "noopener noreferrer");
  }
});

/**
 * Sanitized HTML of model output; never returns executable markup.
 *
 * Where DOMPurify's DOM probes fail it returns its input unchanged, so an
 * unsupported browser gets escaped text rather than raw markup.
 */
function sanitize(html: string): string {
  return DOMPurify.isSupported ? DOMPurify.sanitize(html, PURIFY_OPTIONS) : escapeHtml(html);
}

/** Text as HTML, for a parse failure or an unsupported sanitizer. */
function escapeHtml(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

const renderCache = new Map<string, string>();
const fileCache = new Map<string, string>();
const CACHE_LIMIT = 200;

/** Rendered HTML, cached by source text; a hit is moved to the LRU end. */
function cached(text: string, cache: Map<string, string>, parse: () => string): string {
  const hit = cache.get(text);
  if (hit !== undefined) {
    cache.delete(text);
    cache.set(text, hit);
    return hit;
  }
  let html: string;
  try {
    html = sanitize(parse());
  } catch {
    // Parse failure falls back to escaped plain text.
    html = `<p>${escapeHtml(text).replaceAll("\n", "<br>")}</p>`;
  }
  if (cache.size >= CACHE_LIMIT) {
    const first = cache.keys().next().value;
    if (first !== undefined) cache.delete(first);
  }
  cache.set(text, html);
  return html;
}

/** Render markdown to sanitized HTML; results cached by source text. */
export function renderMarkdown(text: string): string {
  return cached(text, renderCache, () => marked.parse(text, { async: false }));
}

/** Render a markdown file: GitHub line breaks (a single newline is a space),
 * unlike assistant text where a newline is a line break. */
export function renderMarkdownFile(text: string): string {
  return cached(text, fileCache, () => marked.parse(text, { async: false, breaks: false }));
}