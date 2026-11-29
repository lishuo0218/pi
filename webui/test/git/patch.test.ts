// Patch parsing: git's text becomes files, hunks and numbered lines. These
// fixtures are hand-written because they cover what a real repository will not
// produce on demand: renames, mode-only changes, empty files, binary sections,
// quoted paths, and output cut off in the middle of a hunk.
import { describe, expect, it } from "vitest";
import { parseDiff, splitPatch } from "../../bridge/git/patch.ts";

describe("parseDiff", () => {
  it("numbers each side and restarts hunk indices per file", () => {
    const text = [
      "diff --git a/a.txt b/a.txt",
      "index 1111111..2222222 100644",
      "--- a/a.txt",
      "+++ b/a.txt",
      "@@ -1,2 +1,2 @@",
      " one",
      "-two",
      "+TWO",
      "@@ -10,1 +10,2 @@ tail",
      " ten",
      "+eleven",
      "diff --git a/b.txt b/b.txt",
      "index 3333333..4444444 100644",
      "--- a/b.txt",
      "+++ b/b.txt",
      "@@ -1 +1 @@",
      "-x",
      "+y",
    ].join("\n");
    const files = parseDiff(text);
    expect(files.map((file) => file.path)).toEqual(["a.txt", "b.txt"]);
    expect(files[0]?.change).toBe("modified");
    expect(files[0]?.hunks.map((hunk) => hunk.index)).toEqual([0, 1]);
    expect(files[0]?.hunks[0]?.header).toBe("@@ -1,2 +1,2 @@");
    expect(files[0]?.hunks[1]?.lines).toEqual([
      { kind: "ctx", text: "ten", old: 10, new: 10 },
      { kind: "add", text: "eleven", new: 11 },
    ]);
    expect(files[1]?.hunks[0]?.lines).toEqual([
      { kind: "del", text: "x", old: 1 },
      { kind: "add", text: "y", new: 1 },
    ]);
  });

  it("keeps a missing-final-newline note as its own line", () => {
    const text = [
      "diff --git a/a.txt b/a.txt",
      "--- a/a.txt",
      "+++ b/a.txt",
      "@@ -1 +1 @@",
      "-old",
      "\\ No newline at end of file",
      "+new",
      "\\ No newline at end of file",
    ].join("\n");
    expect(parseDiff(text)[0]?.hunks[0]?.lines).toEqual([
      { kind: "del", text: "old", old: 1 },
      { kind: "note", text: "\\ No newline at end of file" },
      { kind: "add", text: "new", new: 1 },
      { kind: "note", text: "\\ No newline at end of file" },
    ]);
  });

  it("describes renames, additions, deletions and mode changes", () => {
    const text = [
      "diff --git a/old.txt b/new.txt",
      "similarity index 100%",
      "rename from old.txt",
      "rename to new.txt",
      "diff --git a/fresh.txt b/fresh.txt",
      "new file mode 100644",
      "index 0000000..e69de29",
      "diff --git a/gone.txt b/gone.txt",
      "deleted file mode 100644",
      "index e69de29..0000000",
      "diff --git a/run.sh b/run.sh",
      "old mode 100644",
      "new mode 100755",
    ].join("\n");
    expect(parseDiff(text)).toEqual([
      { path: "new.txt", origPath: "old.txt", change: "renamed", binary: false, hunks: [] },
      { path: "fresh.txt", origPath: null, change: "added", binary: false, hunks: [] },
      { path: "gone.txt", origPath: null, change: "deleted", binary: false, hunks: [] },
      { path: "run.sh", origPath: null, change: "modified", binary: false, hunks: [] },
    ]);
  });

  it("flags binary sections and keeps their paths", () => {
    const text = [
      "diff --git a/img.png b/img.png",
      "index 1111111..2222222 100644",
      "Binary files a/img.png and b/img.png differ",
    ].join("\n");
    expect(parseDiff(text)).toEqual([
      { path: "img.png", origPath: null, change: "modified", binary: true, hunks: [] },
    ]);
  });

  it("reads paths with spaces and non-ASCII names", () => {
    const text = [
      "diff --git a/my file.txt b/my file.txt",
      "--- a/my file.txt",
      "+++ b/my file.txt",
      "@@ -1 +1 @@",
      "-a",
      "+b",
      // git quotes the path, and writes each non-ASCII byte as an octal escape.
      "diff --git \"a/\\346\\226\\207.txt\" \"b/\\346\\226\\207.txt\"",
      "new file mode 100644",
      "--- /dev/null",
      "+++ \"b/\\346\\226\\207.txt\"",
      "@@ -0,0 +1 @@",
      "+hi",
    ].join("\n");
    expect(parseDiff(text).map((file) => file.path)).toEqual(["my file.txt", "文.txt"]);
  });

  it("keeps the hunks it got when output was cut off", () => {
    const text = [
      "diff --git a/a.txt b/a.txt",
      "--- a/a.txt",
      "+++ b/a.txt",
      "@@ -1,3 +1,3 @@",
      " one",
      "-two",
      "+TWO",
      " three",
      "diff --git a/b.txt b/b.txt",
      "--- a/b.txt",
      "+++ b/b.txt",
      "@@ -1 +1 @@",
      "-x",
    ].join("\n");
    const files = parseDiff(text);
    expect(files.map((file) => file.path)).toEqual(["a.txt", "b.txt"]);
    expect(files[1]?.hunks[0]?.lines).toEqual([{ kind: "del", text: "x", old: 1 }]);
  });
});

describe("splitPatch", () => {
  it("reassembles one hunk into an appliable patch", () => {
    const text = [
      "diff --git a/a.txt b/a.txt",
      "index 1111111..2222222 100644",
      "--- a/a.txt",
      "+++ b/a.txt",
      "@@ -1,2 +1,2 @@",
      " one",
      "-two",
      "+TWO",
      "@@ -10 +10 @@",
      "-ten",
      "+TEN",
    ].join("\n");
    const file = splitPatch(text)[0];
    expect(file).toBeDefined();
    const hunk = file?.hunks[1];
    expect([...(file?.header ?? []), hunk?.header, ...(hunk?.lines ?? [])]).toEqual([
      "diff --git a/a.txt b/a.txt",
      "index 1111111..2222222 100644",
      "--- a/a.txt",
      "+++ b/a.txt",
      "@@ -10 +10 @@",
      "-ten",
      "+TEN",
    ]);
  });

  it("returns nothing for an empty patch", () => {
    expect(splitPatch("")).toEqual([]);
    expect(parseDiff("")).toEqual([]);
  });
});