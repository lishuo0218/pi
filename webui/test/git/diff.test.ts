// Patches and hunk writes against real repositories: the combined HEAD patch,
// each side of a file, a synthesized new-file diff for untracked files, staging /
// unstaging / discarding a single hunk while the other hunk stays put, stale hunk
// indices, full context, binary files and one commit's diff.
import { afterEach, describe, expect, it } from "vitest";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  call,
  cleanupAll,
  commitAll,
  diffOf,
  errorOf,
  git,
  lines,
  makeDir,
  makeRepo,
  patchText,
  statusOf,
  write,
  type Fixture,
} from "./helpers.ts";

const fixtures: Fixture[] = [];
afterEach(() => cleanupAll(fixtures));

async function repoWithTwoHunks(): Promise<string> {
  const fixture = await makeRepo();
  fixtures.push(fixture);
  const dir = fixture.dir;
  await write(dir, "a.txt", lines(20));
  await commitAll(dir, "base");
  await write(dir, "a.txt", lines(20).replace("line 2\n", "CHANGED 2\n").replace("line 18\n", "CHANGED 18\n"));
  return dir;
}

describe("file patches", () => {
  it("reads the worktree side and the index side of one file", async () => {
    const fixture = await makeRepo();
    fixtures.push(fixture);
    const dir = fixture.dir;
    await write(dir, "a.txt", "one\ntwo\n");
    await commitAll(dir, "base");
    await write(dir, "a.txt", "one\nstaged\n");
    await git(dir, ["add", "a.txt"]);
    await write(dir, "a.txt", "one\nworktree\n");

    const worktree = diffOf(await call(dir, { action: "fileDiff", path: "a.txt", mode: "worktree", context: "small" }));
    const index = diffOf(await call(dir, { action: "fileDiff", path: "a.txt", mode: "index", context: "small" }));
    expect(patchText(worktree)).toContain("+worktree");
    expect(patchText(worktree)).not.toContain("+staged");
    expect(patchText(index)).toContain("+staged");
    expect(patchText(index)).not.toContain("+worktree");
  });

  it("reads both sides against HEAD as one patch", async () => {
    const fixture = await makeRepo();
    fixtures.push(fixture);
    const dir = fixture.dir;
    await write(dir, "a.txt", "one\ntwo\n");
    await commitAll(dir, "base");
    await write(dir, "a.txt", "one\nstaged\n");
    await git(dir, ["add", "a.txt"]);
    await write(dir, "a.txt", "one\nworktree\n");

    const head = diffOf(await call(dir, { action: "fileDiff", path: "a.txt", mode: "head", context: "small" }));
    // `git diff HEAD` compares HEAD with the worktree, so the staged line only
    // shows up when the worktree still holds it.
    expect(patchText(head)).toContain("+worktree");
    expect(patchText(head)).not.toContain("+staged");
    expect(head.files[0]?.path).toBe("a.txt");
  });

  it("falls back to the index before the first commit", async () => {
    const fixture = await makeDir();
    fixtures.push(fixture);
    await git(fixture.dir, ["init", "-q", "-b", "main"]);
    await write(fixture.dir, "a.txt", "one\n");
    await git(fixture.dir, ["add", "a.txt"]);
    const head = diffOf(await call(fixture.dir, { action: "fileDiff", path: "a.txt", mode: "head", context: "small" }));
    expect(patchText(head)).toContain("+one");
    expect(head.files[0]?.change).toBe("added");
  });

  it("is empty for a clean side", async () => {
    const fixture = await makeRepo();
    fixtures.push(fixture);
    await write(fixture.dir, "a.txt", "one\n");
    await commitAll(fixture.dir, "base");
    const diff = diffOf(await call(fixture.dir, { action: "fileDiff", path: "a.txt", mode: "worktree", context: "small" }));
    expect(diff.files).toEqual([]);
    expect(diff.truncated).toBe(false);
  });

  it("synthesizes a new-file patch for an untracked file", async () => {
    const fixture = await makeRepo();
    fixtures.push(fixture);
    await write(fixture.dir, "fresh.txt", "hello\nworld\n");
    for (const mode of ["worktree", "head"] as const) {
      const diff = diffOf(await call(fixture.dir, { action: "fileDiff", path: "fresh.txt", mode, context: "small" }));
      expect(diff.files).toHaveLength(1);
      expect(diff.files[0]?.path).toBe("fresh.txt");
      expect(diff.files[0]?.change).toBe("added");
      expect(diff.files[0]?.hunks[0]?.header).toBe("@@ -0,0 +1,2 @@");
      expect(patchText(diff)).toBe("+hello\n+world");
    }
  });

  it("flags an untracked binary file instead of printing bytes", async () => {
    const fixture = await makeRepo();
    fixtures.push(fixture);
    await write(fixture.dir, "bin.dat", "a\0b");
    const diff = diffOf(await call(fixture.dir, { action: "fileDiff", path: "bin.dat", mode: "worktree", context: "small" }));
    expect(diff.files).toEqual([{ path: "bin.dat", origPath: null, change: "modified", binary: true, hunks: [] }]);
  });

  it("numbers the lines of each side", async () => {
    const fixture = await makeRepo();
    fixtures.push(fixture);
    const dir = fixture.dir;
    await write(dir, "a.txt", "one\ntwo\nthree\n");
    await commitAll(dir, "base");
    await write(dir, "a.txt", "one\nTWO\nthree\n");
    const diff = diffOf(await call(dir, { action: "fileDiff", path: "a.txt", mode: "worktree", context: "small" }));
    expect(diff.files[0]?.hunks[0]?.lines).toEqual([
      { kind: "ctx", text: "one", old: 1, new: 1 },
      { kind: "del", text: "two", old: 2 },
      { kind: "add", text: "TWO", new: 2 },
      { kind: "ctx", text: "three", old: 3, new: 3 },
    ]);
  });

  it("carries every unchanged line with full context", async () => {
    const fixture = await makeRepo();
    fixtures.push(fixture);
    const dir = fixture.dir;
    await write(dir, "long.txt", lines(300));
    await commitAll(dir, "base");
    await write(dir, "long.txt", lines(300).replace("line 1\n", "CHANGED 1\n"));

    const small = diffOf(await call(dir, { action: "fileDiff", path: "long.txt", mode: "worktree", context: "small" }));
    const full = diffOf(await call(dir, { action: "fileDiff", path: "long.txt", mode: "worktree", context: "full" }));
    expect(patchText(small)).not.toContain("line 250");
    expect(patchText(full)).toContain("line 250");
    expect(patchText(small)).toContain("+CHANGED 1");
  });

  it("reads one commit's patch as one entry per file", async () => {
    const fixture = await makeRepo();
    fixtures.push(fixture);
    const dir = fixture.dir;
    await write(dir, "a.txt", "one\n");
    await write(dir, "dir/b.txt", "two\n");
    const sha = (await commitAll(dir, "add both")).trim();
    const diff = diffOf(await call(dir, { action: "commitDiff", sha }));
    expect(diff.files.map((file) => file.path)).toEqual(["a.txt", "dir/b.txt"]);
    expect(patchText(diff)).toContain("+one");
    expect(diff.files[0]?.hunks.map((hunk) => hunk.index)).toEqual([0]);
  });
});

describe("hunk writes", () => {
  it("stages one hunk and leaves the other in the worktree", async () => {
    const dir = await repoWithTwoHunks();
    const staged = await call(dir, { action: "hunk", path: "a.txt", side: "worktree", context: "small", hunk: 0, op: "stage" });
    expect(staged.ok).toBe(true);

    const index = diffOf(await call(dir, { action: "fileDiff", path: "a.txt", mode: "index", context: "small" }));
    const worktree = diffOf(await call(dir, { action: "fileDiff", path: "a.txt", mode: "worktree", context: "small" }));
    expect(patchText(index)).toContain("CHANGED 2");
    expect(patchText(index)).not.toContain("CHANGED 18");
    expect(patchText(worktree)).toContain("CHANGED 18");
    expect(patchText(worktree)).not.toContain("CHANGED 2");

    const status = statusOf(await call(dir, { action: "status" }));
    const file = status.files.find((entry) => entry.path === "a.txt");
    expect([file?.index, file?.worktree]).toEqual(["M", "M"]);
    // The worktree file itself never changed.
    expect(await readFile(join(dir, "a.txt"), "utf-8")).toContain("CHANGED 18");
  });

  it("unstages one hunk without touching the worktree", async () => {
    const dir = await repoWithTwoHunks();
    await call(dir, { action: "stage", paths: ["a.txt"] });
    const unstaged = await call(dir, { action: "hunk", path: "a.txt", side: "index", context: "small", hunk: 0, op: "unstage" });
    expect(unstaged.ok).toBe(true);

    const index = diffOf(await call(dir, { action: "fileDiff", path: "a.txt", mode: "index", context: "small" }));
    const worktree = diffOf(await call(dir, { action: "fileDiff", path: "a.txt", mode: "worktree", context: "small" }));
    expect(patchText(index)).toContain("CHANGED 18");
    expect(patchText(index)).not.toContain("CHANGED 2");
    expect(patchText(worktree)).toContain("CHANGED 2");
  });

  it("discards one hunk and keeps the other", async () => {
    const dir = await repoWithTwoHunks();
    const discarded = await call(dir, { action: "hunk", path: "a.txt", side: "worktree", context: "small", hunk: 1, op: "discard" });
    expect(discarded.ok).toBe(true);

    const content = await readFile(join(dir, "a.txt"), "utf-8");
    expect(content).toContain("CHANGED 2");
    expect(content).not.toContain("CHANGED 18");
    expect(content).toContain("line 18");
  });

  it("refuses a hunk index that no longer exists", async () => {
    const dir = await repoWithTwoHunks();
    const reply = await call(dir, { action: "hunk", path: "a.txt", side: "worktree", context: "small", hunk: 7, op: "stage" });
    expect(errorOf(reply).error).toContain("请刷新");
  });

  it("refuses a hunk op paired with the wrong side", async () => {
    const dir = await repoWithTwoHunks();
    const reply = await call(dir, { action: "hunk", path: "a.txt", side: "index", context: "small", hunk: 0, op: "stage" });
    expect(errorOf(reply).code).toBe("invalid-request");
  });
});