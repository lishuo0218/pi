// @vitest-environment jsdom
// A render smoke test for the components split out of app.tsx: it catches a
// broken import cycle, a missing prop or a hook-order mistake that type
// checking cannot see. Behaviour stays in the units' own tests.
import { h } from "preact";
import { render } from "preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Composer } from "../src/composer.tsx";
import { MessageStream } from "../src/message-stream.tsx";
import { ProblemBanner, QueueBar, RetryBanner } from "../src/banners.tsx";
import { Topbar } from "../src/topbar.tsx";
import { store } from "../src/stores.ts";

// jsdom has no ResizeObserver; the composer only uses it to publish the
// composer's height, which no assertion here depends on.
globalThis.ResizeObserver ??= class {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
} as unknown as typeof ResizeObserver;

let container: HTMLDivElement | null = null;

function mount(node: h.JSX.Element): HTMLDivElement {
  container = document.createElement("div");
  document.body.append(container);
  render(node, container);
  return container;
}

afterEach(() => {
  if (container !== null) render(null, container);
  container = null;
  document.body.innerHTML = "";
});

const noop = (): void => {};

describe("app shell components", () => {
  it("draws an empty transcript with the empty state", () => {
    store.reset();
    const el = mount(h(MessageStream, { running: false, theme: "dark", onFork: noop }));
    expect(el.querySelector("main.stream-scroll")?.getAttribute("aria-label")).toBe("对话");
    expect(el.querySelector(".empty-state")).not.toBeNull();
  });

  it("draws the top bar with the panel toggles", () => {
    const el = mount(
      h(Topbar, {
        connState: "open",
        running: false,
        compacting: false,
        sessionName: "会话",
        sessionTotals: { input: 1200, output: 300, cost: 0.0123 },
        contextUsage: { tokens: 1000, contextWindow: 200_000, percent: 1 },
        onCompact: noop,
        onToggleGit: noop,
        gitOpen: false,
        onToggleTheme: noop,
        theme: "dark",
        sidebarOpen: true,
        onToggleSidebar: noop,
        todoOpen: false,
        onToggleTodo: noop,
      }),
    );
    expect(el.querySelector("header.topbar .title-text")?.textContent).toBe("会话");
    expect(el.querySelector(".session-cost")?.textContent).toBe("↑1.2k ↓300 · $0.0123");
    expect(el.querySelector(".conn-badge")?.textContent).toBe("已连接");
    // An icon-only button needs its own accessible name.
    expect(el.querySelector('button[aria-label="切换主题"]')).not.toBeNull();
  });

  it("draws the composer with a labelled editor and send button", () => {
    const el = mount(
      h(Composer, {
        running: false,
        commands: [],
        injected: null,
        readOnly: false,
        theme: "dark",
        model: null,
        models: [],
        customEntries: [],
        thinkingLevel: null,
        thinkingLevels: null,
        onSetModel: noop,
        onSetThinking: noop,
        onAddModel: noop,
        onEditModel: noop,
        onDeleteModel: noop,
        onSendWithMode: noop,
        onStop: noop,
      }),
    );
    expect(el.querySelector('[aria-label="消息"]')?.getAttribute("contenteditable")).toBe("true");
    expect(el.querySelector('button[aria-label="发送"]')).not.toBeNull();
  });

  it("sends the draft text through onSendWithMode on Enter", async () => {
    const sent = vi.fn();
    const el = mount(
      h(Composer, {
        running: false,
        commands: [],
        injected: null,
        readOnly: false,
        theme: "dark",
        model: null,
        models: [],
        customEntries: [],
        thinkingLevel: null,
        thinkingLevels: null,
        onSetModel: noop,
        onSetThinking: noop,
        onAddModel: noop,
        onEditModel: noop,
        onDeleteModel: noop,
        onSendWithMode: sent,
        onStop: noop,
      }),
    );
    const editor = el.querySelector<HTMLDivElement>('[aria-label="消息"]')!;
    editor.textContent = "你好";
    editor.dispatchEvent(new Event("input", { bubbles: true }));
    // The draft text goes through state, which preact flushes at the tick end.
    await new Promise((resolve) => setTimeout(resolve, 0));
    editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(sent).toHaveBeenCalledWith("queue", "你好", []);
  });

  it("announces the notices", () => {
    const el = mount(
      h("div", null, [
        h(ProblemBanner, { children: "pi 已退出" }),
        h(QueueBar, { count: 2, onClear: noop }),
        h(RetryBanner, { retry: { attempt: 1, maxAttempts: 3, errorMessage: "超时" }, onCancel: noop }),
      ]),
    );
    expect(el.querySelectorAll('[role="alert"]').length).toBe(1);
    expect(el.querySelectorAll('[role="status"]').length).toBe(2);
    expect(el.querySelector(".queue-bar")?.textContent).toContain("队列中 2 条消息");
  });
});