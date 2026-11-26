// Diff parsing shared by the edit cards and the file preview: pi's display diff
// becomes rows, changed runs are paired for word highlight, and skip markers
// separate hunks (including the ones the preview joins across edits).
import { describe, expect, it } from "vitest";
import { diffStats, pairRows, parseRows } from "../src/diff-view.tsx";

describe("parseRows", () => {
  it("reads pi's sign, padded number and content", () => {
    expect(parseRows("+ 12 added\n-  7 removed\n  8 same")).toEqual([
      { kind: "add", num: "12", text: "added" },
      { kind: "del", num: "7", text: "removed" },
      { kind: "ctx", num: "8", text: "same" },
    ]);
  });

  it("turns padding-wrapped skip markers into skip rows", () => {
    // formatLineDiff writes " " + width spaces + " ..." for an elided gap.
    expect(parseRows("+1 a\n    ...\n+2 b")).toEqual([
      { kind: "add", num: "1", text: "a" },
      { kind: "skip" },
      { kind: "add", num: "2", text: "b" },
    ]);
  });

  it("keeps a row whose number is missing", () => {
    expect(parseRows("+x")).toEqual([{ kind: "add", num: "", text: "x" }]);
  });
});

describe("pairRows", () => {
  it("pairs a del run with the add run that follows it", () => {
    const groups = pairRows(parseRows("-1 a\n-2 b\n+1 A\n+2 B"));
    expect(groups.map((group) => group.kind)).toEqual(["pair", "pair"]);
  });

  it("keeps surplus rows single and flushes on context and skip rows", () => {
    const groups = pairRows(parseRows("-1 a\n-2 b\n+1 A\n2 ctx\n...\n+3 c"));
    expect(groups.map((group) => group.kind)).toEqual(["pair", "del", "ctx", "skip", "add"]);
  });
});

describe("diffStats", () => {
  it("counts added and removed rows only", () => {
    expect(diffStats(parseRows("+1 a\n-1 b\n 2 c\n...\n+3 d"))).toEqual({ added: 2, removed: 1 });
  });
});