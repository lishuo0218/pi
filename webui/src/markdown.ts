// Markdown -> sanitized HTML. marked parses (raw HTML passes through: model
// output uses <details>, <br> and tables); highlight.js colours code blocks;
// DOMPurify then enforces one policy, because model output and commit messages
// are untrusted wire input — prompt injection can put anything in a message.
// Commit text renders through a second instance that has no images, so opening a
// diff cannot fetch a URL the reader never clicked.
import { marked, Marked, type Tokens } from "marked";
import hljs from "highlight.js/lib/common";
import DOMPurify, { type Config } from "dompurify";

/** Fenced code, highlighted. Shared by both renderers below. */
const CODE_RENDERER = {
  code({ text, lang }: { text: string; lang?: string }): string {
    const language = lang && hljs.getLanguage(lang) ? lang : undefined;
    const body = language
      ? hljs.highlight(text, { language }).value
      : hljs.highlightAuto(text).value;
    const cls = language ? ` class="hljs language-${language}"` : ' class="hljs"';
    return `<pre><code${cls}>${body}</code></pre>`;
  },
};

marked.use({ gfm: true, breaks: true, renderer: CODE_RENDERER });

/**
 * Commit messages: assistant text's line breaks, except that an image becomes a
 * link to its source. `![shot](https://…)` in a message would otherwise fetch
 * that URL just from opening the diff, so it stays a deliberate click. Its own
 * instance, because `marked.use` would change every other renderer too.
 */
const commitMarked = new Marked({
  gfm: true,
  breaks: true,
  renderer: {
    ...CODE_RENDERER,
    image({ href, text }: Tokens.Image): string {
      const label = text === "" ? href : text;
      // Both halves are raw text from the token, so each is escaped here.
      return `<a href="${escapeAttribute(href)}">${escapeHtml(label)}</a>`;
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

/** Text as an attribute value. */
function escapeAttribute(text: string): string {
  return escapeHtml(text).replaceAll('"', "&quot;");
}

/** One rendered-HTML cache: its entries plus the characters they hold. */
type TextCache = { entries: Map<string, string>; chars: number };

const renderCache: TextCache = { entries: new Map(), chars: 0 };
const fileCache: TextCache = { entries: new Map(), chars: 0 };
const subjectCache: TextCache = { entries: new Map(), chars: 0 };
const commitCache: TextCache = { entries: new Map(), chars: 0 };

/**
 * Characters of source plus HTML one cache may hold. Assistant text streams in
 * with one new entry per snapshot, so an entry count still grows with the
 * conversation; the budget is what bounds the memory. Oldest entries go first
 * (a hit re-inserts, so Map order is the LRU order).
 */
const CACHE_CHARS = 4_000_000;
/** One answer larger than this is rendered but not kept. */
const MAX_ENTRY_CHARS = 1_000_000;

/** Rendered HTML, cached by source text; a hit is moved to the LRU end. */
function cached(cache: TextCache, text: string, parse: () => string): string {
  const hit = cache.entries.get(text);
  if (hit !== undefined) {
    cache.entries.delete(text);
    cache.entries.set(text, hit);
    return hit;
  }
  let html: string;
  try {
    html = sanitize(parse());
  } catch {
    // Parse failure falls back to escaped plain text.
    html = `<p>${escapeHtml(text).replaceAll("\n", "<br>")}</p>`;
  }
  const cost = text.length + html.length;
  if (cost <= MAX_ENTRY_CHARS) {
    cache.entries.set(text, html);
    cache.chars += cost;
    for (const [key, value] of cache.entries) {
      if (cache.chars <= CACHE_CHARS) break;
      cache.entries.delete(key);
      cache.chars -= key.length + value.length;
    }
  }
  return html;
}

/** Render markdown to sanitized HTML; results cached by source text. */
export function renderMarkdown(text: string): string {
  return cached(renderCache, text, () => marked.parse(text, { async: false }));
}

/** Render a markdown file: GitHub line breaks (a single newline is a space),
 * unlike assistant text where a newline is a line break. */
export function renderMarkdownFile(text: string): string {
  return cached(fileCache, text, () => marked.parse(text, { async: false, breaks: false }));
}

/**
 * Render a commit subject as one inline line: no headings, lists or fences. It is
 * a reference like `#123` or `**breaking**`, not a document, so block syntax has
 * to stay literal text.
 */
export function renderCommitSubject(text: string): string {
  return cached(subjectCache, text, () => commitMarked.parseInline(text, { async: false }));
}

/** Render a commit message body; an image becomes a link to its source. */
export function renderCommitMarkdown(text: string): string {
  return cached(commitCache, text, () => commitMarked.parse(text, { async: false }));
}