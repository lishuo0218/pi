// Path scoping for the browser-facing read endpoints: everything must stay
// inside the pi working directory, after realpath. Both S2/S3 regressions were
// escapes through this rule, so each refusal is pinned here.
import { mkdtemp, mkdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { scopePath } from "../bridge/cwd-path.ts";
import { scopedSessionFile } from "../bridge/session-path.ts";

let root = "";

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "pi-webui-scope-")));
  await mkdir(join(root, "work", "sub"), { recursive: true });
  await writeFile(join(root, "work", "sub", "a.txt"), "a");
  await writeFile(join(root, "outside.txt"), "outside");
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("scopePath", () => {
  it("resolves a relative path inside the cwd", async () => {
    const cwd = join(root, "work");
    expect(await scopePath(cwd, "sub/a.txt")).toEqual({ kind: "ok", path: join(cwd, "sub", "a.txt") });
  });

  it("resolves the cwd itself", async () => {
    const cwd = join(root, "work");
    expect(await scopePath(cwd, ".")).toEqual({ kind: "ok", path: cwd });
  });

  it("refuses a relative escape", async () => {
    expect(await scopePath(join(root, "work"), "../outside.txt")).toEqual({
      kind: "error",
      error: "outside working directory",
    });
  });

  it("refuses an absolute path outside the cwd", async () => {
    expect((await scopePath(join(root, "work"), join(root, "outside.txt"))).kind).toBe("error");
  });

  it("refuses a symlink that points outside", async () => {
    const cwd = join(root, "work");
    await mkdir(join(root, "outside-dir"));
    await writeFile(join(root, "outside-dir", "x.txt"), "x");
    // A junction is the symlink a non-admin Windows account can create.
    await symlink(join(root, "outside-dir"), join(cwd, "link"), process.platform === "win32" ? "junction" : "dir");
    expect(await scopePath(cwd, "link/x.txt")).toEqual({ kind: "error", error: "outside working directory" });
  });

  it("accepts a name that merely starts with two dots", async () => {
    // `..notes` is an ordinary directory name; only `..` itself and `../` are
    // escapes, and treating the prefix as one hid real files.
    const cwd = join(root, "work");
    await mkdir(join(cwd, "..notes"));
    await writeFile(join(cwd, "..notes", "x.md"), "x");
    expect(await scopePath(cwd, "..notes/x.md")).toEqual({ kind: "ok", path: join(cwd, "..notes", "x.md") });
  });

  it("reports a missing path as an error, not a resolved path", async () => {
    const scoped = await scopePath(join(root, "work"), "missing.txt");
    expect(scoped.kind).toBe("error");
  });
});

describe("scopedSessionFile", () => {
  it("accepts a .jsonl inside the sessions root", async () => {
    const sessions = join(root, "work");
    await writeFile(join(sessions, "s1.jsonl"), "{}");
    expect(await scopedSessionFile(sessions, join(sessions, "s1.jsonl"))).toEqual({
      kind: "ok",
      path: join(sessions, "s1.jsonl"),
    });
  });

  it("refuses a file outside the sessions root", async () => {
    expect(await scopedSessionFile(join(root, "work"), join(root, "outside.txt"))).toEqual({
      kind: "error",
      error: "路径不在会话目录内",
    });
  });

  it("refuses a non-session file inside the root", async () => {
    const sessions = join(root, "work");
    await writeFile(join(sessions, "notes.txt"), "x");
    expect(await scopedSessionFile(sessions, join(sessions, "notes.txt"))).toEqual({
      kind: "error",
      error: "路径不在会话目录内",
    });
  });

  it("refuses an empty or non-string path", async () => {
    const sessions = join(root, "work");
    expect((await scopedSessionFile(sessions, "")).kind).toBe("error");
    expect((await scopedSessionFile(sessions, 42)).kind).toBe("error");
  });
});