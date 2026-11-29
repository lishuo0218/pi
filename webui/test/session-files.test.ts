// Session files: the per-turn file list carries each file's own diff for the
// preview, joining repeated edits of one file in order.
import { describe, expect, it } from "vitest";
import { sessionFiles } from "../src/session-files.ts";
import { ToolStore } from "../src/tool-store.ts";

/** A finished edit of `path` with the display diff pi reported. */
function edit(tools: ToolStore, id: string, path: string, diff: string): void {
  tools.start(id, "edit", { path, edits: [{ oldText: "a", newText: "b" }] });
  tools.end(id, "edit", { content: [{ type: "text", text: "ok" }], details: { diff } }, false);
}

describe("sessionFiles diffs", () => {
  it("keeps the display diff of a file for this turn", () => {
    const tools = new ToolStore();
    tools.beginTurn(1, "first");
    edit(tools, "c1", "src/a.ts", "+1 b\n 2 keep");
    const files = sessionFiles(tools).turns[0]?.files ?? [];
    expect(files.map((file) => file.diff)).toEqual(["+1 b\n 2 keep"]);
  });

  it("joins repeated edits of one file in order, separated by a skip row", () => {
    const tools = new ToolStore();
    tools.beginTurn(1, "first");
    edit(tools, "c1", "src/a.ts", "+1 b");
    edit(tools, "c2", "src/a.ts", "-1 b\n+2 c");
    const files = sessionFiles(tools).turns[0]?.files ?? [];
    expect(files).toHaveLength(1);
    expect(files[0]?.diff).toBe("+1 b\n...\n-1 b\n+2 c");
    // Counts add up across both edits, not across the merged text.
    expect({ added: files[0]?.added, removed: files[0]?.removed }).toEqual({ added: 2, removed: 1 });
  });

  it("gives a write an all-added diff, since its result carries none", () => {
    const tools = new ToolStore();
    tools.beginTurn(1, "first");
    tools.start("c1", "write", { path: "new.txt", content: "one\ntwo\n" });
    tools.end("c1", "write", { content: [{ type: "text", text: "ok" }] }, false);
    const file = sessionFiles(tools).turns[0]?.files[0];
    expect(file?.diff.split("\n").map((line) => line.split(" ")[0])).toEqual(["+1", "+2"]);
    expect({ added: file?.added, removed: file?.removed }).toEqual({ added: 2, removed: 0 });
  });

  it("leaves a running edit without a diff until pi reports one", () => {
    const tools = new ToolStore();
    tools.beginTurn(1, "first");
    tools.start("c1", "edit", { path: "src/a.ts", edits: [{ oldText: "a", newText: "b" }] });
    const file = sessionFiles(tools).turns[0]?.files[0];
    expect(file?.diff).toBe("");
  });
});
describe("sessionFiles caching", () => {
  it("reuses the last result until the tool store changes", () => {
    const tools = new ToolStore();
    tools.beginTurn(1, "first");
    edit(tools, "c1", "src/a.ts", "+1 b");
    const first = sessionFiles(tools);
    // The stream re-renders on every token; an unchanged store must not
    // recompute every diff of the session.
    expect(sessionFiles(tools)).toBe(first);

    edit(tools, "c2", "src/a.ts", "+2 c");
    const second = sessionFiles(tools);
    expect(second).not.toBe(first);
    expect(second.turns[0]?.files[0]?.diff).toBe("+1 b\n...\n+2 c");
  });
});
