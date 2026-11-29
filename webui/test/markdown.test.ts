// @vitest-environment jsdom
// Model output is untrusted wire input: this pins the sanitizer policy with the
// payloads an injected prompt can put into a message, and the markdown features
// that must survive it.
import { describe, expect, it } from "vitest";
import { renderMarkdown, renderMarkdownFile } from "../src/markdown.ts";

/** Payloads that must never reach the DOM as markup, a script or an event. */
const PAYLOADS = [
  "[x](javascript:alert(1))",
  "[x](JaVaScRiPt:alert(1))",
  "[x](<java script:alert(1)>)",
  '[x](data:text/html,<script>alert(1)</script>)',
  '<img src=x onerror="alert(1)">',
  '<img src="data:text/html;base64,PHNjcmlwdD4=">',
  '<svg onload="alert(1)"><circle /></svg>',
  '<math><mtext><script>alert(1)</script></mtext></math>',
  '<iframe src="javascript:alert(1)"></iframe>',
  '<style>@import url("https://evil.example/x.css");</style>',
  '<form action="https://evil.example"><input name="x"></form>',
  '<a href="javascript:alert(1)">x</a>',
  '<details open ontoggle="alert(1)">x</details>',
  '<template><img src=x onerror="alert(1)"></template>',
  '<base href="https://evil.example/">',
  '<link rel="stylesheet" href="https://evil.example/x.css">',
  '<object data="javascript:alert(1)"></object>',
  '<embed src="javascript:alert(1)">',
  '<video><source onerror="alert(1)"></video>',
  '<p title="x" onclick="alert(1)">y</p>',
];

/** Markup the sanitizer must have removed from an output string. */
const FORBIDDEN = [
  "javascript:",
  "<script",
  "<iframe",
  "<object",
  "<embed",
  "<style",
  "<form",
  "<base",
  "<link",
  "<svg",
  "<math",
  "<template",
  " onerror=",
  " onclick=",
  " ontoggle=",
];

describe("renderMarkdown sanitizing", () => {
  for (const payload of PAYLOADS) {
    it(`neutralizes ${payload}`, () => {
      const html = renderMarkdown(payload);
      for (const marker of FORBIDDEN) {
        expect(html.toLowerCase()).not.toContain(marker);
      }
    });
  }

  it("keeps the text of a stripped link instead of dropping it", () => {
    expect(renderMarkdown("[点击](javascript:alert(1))")).toContain("点击");
  });
});

describe("renderMarkdown features", () => {
  it("renders markdown structure", () => {
    const html = renderMarkdown("**粗体** 与 `code`");
    expect(html).toContain("<strong>粗体</strong>");
    expect(html).toContain("<code>code</code>");
  });

  it("highlights fenced code with the fence language", () => {
    const html = renderMarkdown("```ts\nconst a = 1;\n```");
    expect(html).toContain('class="hljs language-ts"');
    expect(html).toContain('class="hljs-keyword"');
  });

  it("keeps the raw HTML model output actually uses", () => {
    const html = renderMarkdown("<details><summary>展开</summary>正文</details>");
    expect(html).toContain("<details>");
    expect(html).toContain("<summary>展开</summary>");
  });

  it("opens links in a new tab without leaking the opener", () => {
    const html = renderMarkdown("[pi](https://example.com)");
    expect(html).toContain('href="https://example.com"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
  });

  it("keeps data: images (screenshots pasted into a message)", () => {
    const html = renderMarkdown("![shot](data:image/png;base64,iVBORw0KGgo=)");
    expect(html).toContain('src="data:image/png;base64,iVBORw0KGgo="');
  });

  it("treats a single newline as a line break in assistant text", () => {
    expect(renderMarkdown("一\n二")).toContain("<br>");
  });

  it("treats a single newline as a space in a markdown file", () => {
    expect(renderMarkdownFile("一\n二")).not.toContain("<br>");
  });
});

describe("renderMarkdown cache", () => {
  it("returns the same HTML for the same source", () => {
    const source = "| a | b |\n| - | - |\n| 1 | 2 |";
    expect(renderMarkdown(source)).toBe(renderMarkdown(source));
  });

  it("still renders correctly after evicting old entries", () => {
    for (let i = 0; i < 250; i++) renderMarkdown(`条目 ${i}`);
    expect(renderMarkdown("**最后**")).toContain("<strong>最后</strong>");
  });
});