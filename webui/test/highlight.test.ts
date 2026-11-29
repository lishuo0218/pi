// @vitest-environment jsdom
// Rendering one code line: hljs colours, the text stays exactly as written, and
// the word-change overlay reopens the syntax classes inside it.
import { describe, expect, it } from "vitest";
import { langForPath, lineHtml, markedLineHtml } from "../src/highlight.ts";

/** Visible text of a rendered line: tags stripped, entities decoded. */
function textOf(html: string): string {
  return html
    .replace(/<[^>]*>/g, "")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#x27;", "'")
    .replaceAll("&amp;", "&");
}

describe("langForPath", () => {
  it("maps the common extensions and ignores the rest", () => {
    expect(langForPath("src/app.tsx")).toBe("typescript");
    expect(langForPath("README.md")).toBe("markdown");
    expect(langForPath("Makefile")).toBeUndefined();
    expect(langForPath("x.unknownext")).toBeUndefined();
  });
});

describe("markedLineHtml", () => {
  it("escapes the line when there is no language", () => {
    const html = markedLineHtml("<script>alert(1)</script>", undefined, []);
    expect(html).not.toContain("<script");
    expect(textOf(html)).toBe("<script>alert(1)</script>");
  });

  it("colours tokens of the given language", () => {
    expect(markedLineHtml("const a = 1;", "typescript", [])).toContain(
      '<span class="hljs-keyword">const</span>',
    );
  });

  it("keeps the line's own whitespace and text", () => {
    const line = "  if (a && b) {  ";
    expect(textOf(markedLineHtml(line, "typescript", []))).toBe(line);
  });

  it("caches per language, not per text", () => {
    const line = "# 标题";
    expect(markedLineHtml(line, "markdown", [])).toContain("hljs-section");
    expect(markedLineHtml(line, "python", [])).toContain("hljs-comment");
    expect(markedLineHtml(line, "python", [])).toContain("hljs-comment");
  });

  it("still renders correctly after evicting old lines", () => {
    for (let i = 0; i < 1100; i++) markedLineHtml(`const v${i} = ${i};`, "typescript", []);
    expect(markedLineHtml("const last = 1;", "typescript", [])).toContain(
      '<span class="hljs-keyword">const</span>',
    );
  });
});

describe("lineHtml", () => {
  it("overlays a changed word inside the syntax colour", () => {
    const html = lineHtml(
      "const a = 1;",
      "typescript",
      [
        { text: "const", changed: true },
        { text: " a = 1;", changed: false },
      ],
      "add",
    );
    expect(html).toContain('<span class="diff-word add"><span class="hljs-keyword">const</span></span>');
    expect(textOf(html)).toBe("const a = 1;");
  });

  it("renders a plain line without word segments", () => {
    expect(lineHtml("a < b", undefined, null, null)).toBe("a &lt; b");
  });
});