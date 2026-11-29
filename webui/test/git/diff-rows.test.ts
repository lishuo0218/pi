// Display model of the Git diff pane: side-by-side pairing, folding of long
// context runs, search hits that survive folds, and the counts and widths the
// pane derives from a patch.
import { describe, expect, it } from "vitest";
import type { GitDiffFile, GitDiffLine } from "../../bridge/git/types";
import { buildItems, diffStats, findHits, HIT_LIMIT, itemOf, type DiffItem } from "../../src/git/diff-rows.ts";

function ctx(text: string, old: number, next: number): GitDiffLine {
  return { kind: "ctx", text, old, new: next };
}

function add(text: string, next: number): GitDiffLine {
  return { kind: "add", text, new: next };
}

function del(text: string, old: number): GitDiffLine {
  return { kind: "del", text, old };
}

/** One file with one hunk holding `lines`; both sides numbered from 1. */
function file(path: string, lines: GitDiffLine[], extra: Partial<GitDiffFile> = {}): GitDiffFile {
  return {
    path,
    origPath: null,
    change: "modified",
    binary: false,
    hunks: [{ index: 0, header: "@@ -1,3 +1,3 @@", lines }],
    ...extra,
  };
}

function kinds(items: DiffItem[]): string[] {
  return items.map((item) => item.kind);
}

describe("buildItems", () => {
  it("pairs a change block into side-by-side rows, empty side last", () => {
    const items = buildItems([file("a.txt", [ctx("one", 1, 1), del("old", 2), add("new", 2), ctx("two", 3, 3)])], "split", new Set(), new Set());
    expect(kinds(items)).toEqual(["file", "hunk", "duo", "duo", "duo"]);
    expect(items[2]).toMatchObject({ kind: "duo", del: 0, add: 0 });
    expect(items[3]).toMatchObject({ kind: "duo", del: 1, add: 2 });
    expect(items[4]).toMatchObject({ kind: "duo", del: 3, add: 3 });
  });

  it("leaves the side empty when a block has more lines on one side", () => {
    const items = buildItems([file("a.txt", [del("a", 1), del("b", 2), add("c", 1)])], "split", new Set(), new Set());
    const duos = items.filter((item) => item.kind === "duo");
    expect(duos).toEqual([
      { kind: "duo", file: 0, hunk: 0, del: 0, add: 2 },
      { kind: "duo", file: 0, hunk: 0, del: 1, add: null },
    ]);
  });

  it("keeps one row per line in the unified view", () => {
    const items = buildItems([file("a.txt", [ctx("one", 1, 1), del("old", 2), add("new", 2)])], "unified", new Set(), new Set());
    expect(kinds(items)).toEqual(["file", "hunk", "line", "line", "line"]);
    expect(items.slice(2)).toMatchObject([
      { kind: "line", row: 0 },
      { kind: "line", row: 1 },
      { kind: "line", row: 2 },
    ]);
  });

  it("folds a long context run down to its head and tail", () => {
    const body = Array.from({ length: 20 }, (_, index) => ctx(`c${index}`, index + 1, index + 1));
    const items = buildItems([file("a.txt", body)], "unified", new Set(), new Set());
    expect(kinds(items)).toEqual(["file", "hunk", "line", "line", "line", "fold", "line", "line", "line"]);
    expect(items[5]).toMatchObject({ kind: "fold", id: "f0.0.0", count: 14 });
  });

  it("keeps a short context run inline", () => {
    const body = Array.from({ length: 10 }, (_, index) => ctx(`c${index}`, index + 1, index + 1));
    expect(kinds(buildItems([file("a.txt", body)], "unified", new Set(), new Set()))).toEqual([
      "file",
      "hunk",
      ...Array.from({ length: 10 }, () => "line"),
    ]);
  });

  it("shows a folded run in full when every fold is open", () => {
    const body = Array.from({ length: 20 }, (_, index) => ctx(`c${index}`, index + 1, index + 1));
    const items = buildItems([file("a.txt", body)], "unified", "all", new Set());
    expect(items.filter((item) => item.kind === "line")).toHaveLength(20);
  });

  it("gives each context run of a hunk its own fold id", () => {
    const lines = [...Array.from({ length: 12 }, (_, index) => ctx(`a${index}`, index + 1, index + 1)), add("x", 13), ...Array.from({ length: 12 }, (_, index) => ctx(`b${index}`, index + 13, index + 14))];
    const items = buildItems([file("a.txt", lines)], "unified", new Set(), new Set());
    const folds = items.filter((item) => item.kind === "fold");
    expect(folds.map((item) => (item.kind === "fold" ? item.id : ""))).toEqual(["f0.0.0", "f0.0.1"]);
  });

  it("renders only the header of a collapsed file", () => {
    const items = buildItems([file("a.txt", [ctx("one", 1, 1)]), file("b.txt", [add("x", 1)])], "split", new Set(), new Set([0]));
    expect(kinds(items)).toEqual(["file", "file", "hunk", "duo"]);
  });

  it("marks a binary file instead of listing hunks and keeps notes as rows", () => {
    const binary = file("bin.png", [], { binary: true });
    expect(kinds(buildItems([binary], "split", new Set(), new Set()))).toEqual(["file", "binary"]);
    const note = file("a.txt", [{ kind: "note", text: "\\ No newline at end of file" }]);
    expect(kinds(buildItems([note], "split", new Set(), new Set()))).toEqual(["file", "hunk", "note"]);
  });
});

describe("findHits", () => {
  const patch = [file("a.txt", [ctx("Hello world", 1, 1), del("hello again", 2), add("HELLO", 2)])];

  it("finds every match, ignoring case by default", () => {
    expect(findHits(patch, "hello", { caseSensitive: false, regex: false })).toEqual({
      hits: [
        { file: 0, hunk: 0, row: 0, start: 0, length: 5 },
        { file: 0, hunk: 0, row: 1, start: 0, length: 5 },
        { file: 0, hunk: 0, row: 2, start: 0, length: 5 },
      ],
      limited: false,
    });
  });

  it("honours case sensitivity and regular expressions", () => {
    expect(findHits(patch, "HELLO", { caseSensitive: true, regex: false }).hits).toEqual([
      { file: 0, hunk: 0, row: 2, start: 0, length: 5 },
    ]);
    expect(findHits(patch, "^h.llo", { caseSensitive: false, regex: true }).hits).toHaveLength(3);
  });

  it("reports nothing for an empty query, a broken pattern or a note line", () => {
    expect(findHits(patch, "", { caseSensitive: false, regex: false }).hits).toEqual([]);
    expect(findHits(patch, "(", { caseSensitive: false, regex: true }).hits).toEqual([]);
    const note = [file("a.txt", [{ kind: "note", text: "\\ No newline at end of file" }])];
    expect(findHits(note, "newline", { caseSensitive: false, regex: false }).hits).toEqual([]);
  });

  it("steps past a zero-width match instead of losing the rest of the line", () => {
    // `\s*` matches empty at index 0 of "a b": the old loop gave up there and
    // never reported the space it covers on the same line.
    const line = [file("a.txt", [ctx("a b", 1, 1)])];
    expect(findHits(line, "\\s*", { caseSensitive: false, regex: true }).hits).toEqual([
      { file: 0, hunk: 0, row: 0, start: 1, length: 1 },
    ]);
  });

  it("stops at the hit cap and says the count is cut", () => {
    const many = [file("a.txt", [ctx("x x x", 1, 1)])];
    expect(findHits(many, "x", { caseSensitive: false, regex: false }).limited).toBe(false);
    const crowded = [
      file(
        "a.txt",
        Array.from({ length: HIT_LIMIT + 10 }, (_, index) => ctx(`hit ${index}`, index + 1, index + 1)),
      ),
    ];
    const capped = findHits(crowded, "hit", { caseSensitive: false, regex: false });
    expect(capped.hits).toHaveLength(HIT_LIMIT);
    expect(capped.limited).toBe(true);
  });
});

describe("itemOf", () => {
  const patch = [file("a.txt", [ctx("one", 1, 1), del("two", 2), add("TWO", 2)])];

  it("finds the row of a hit in both layouts", () => {
    const hit = { file: 0, hunk: 0, row: 2, start: 0, length: 3 };
    expect(itemOf(buildItems(patch, "split", new Set(), new Set()), hit)).toBe(3);
    expect(itemOf(buildItems(patch, "unified", new Set(), new Set()), hit)).toBe(4);
  });

  it("returns -1 when a fold or a collapsed file hides the hit", () => {
    const long = [file("a.txt", Array.from({ length: 20 }, (_, index) => ctx(`c${index}`, index + 1, index + 1)))];
    const items = buildItems(long, "unified", new Set(), new Set());
    expect(itemOf(items, { file: 0, hunk: 0, row: 9, start: 0, length: 1 })).toBe(-1);
    expect(itemOf(buildItems(patch, "unified", new Set(), new Set([0])), { file: 0, hunk: 0, row: 2, start: 0, length: 3 })).toBe(-1);
  });
});

describe("diffStats", () => {
  it("counts added and removed lines across files", () => {
    const files = [file("a.txt", [ctx("x", 1, 1), add("y", 2), del("z", 2)]), file("b.txt", [add("q", 1), add("r", 2)])];
    expect(diffStats(files)).toEqual({ add: 3, del: 1 });
    expect(diffStats([])).toEqual({ add: 0, del: 0 });
  });
});

