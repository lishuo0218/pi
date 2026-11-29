// The page side of the Git view accepts a diff only when every field of it is
// well formed. The reply is a wire boundary, so a broken file, hunk or line
// becomes an error reply instead of a half-parsed pane.
import { afterEach, describe, expect, it, vi } from "vitest";
import { callGit } from "../../src/git/api.ts";

function stubReply(body: unknown): void {
  vi.stubGlobal("fetch", () => Promise.resolve(new Response(JSON.stringify(body), { status: 200 })));
}

function reply(diff: unknown): void {
  stubReply({ ok: true, action: "diff", diff });
}

const LINES = [
  { kind: "ctx", text: "one", old: 1, new: 1 },
  { kind: "del", text: "old", old: 2 },
  { kind: "add", text: "new", new: 2 },
  { kind: "note", text: "\\ No newline at end of file" },
];

function file(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    path: "a.txt",
    origPath: null,
    change: "modified",
    binary: false,
    hunks: [{ index: 0, header: "@@ -1,2 +1,2 @@", lines: LINES }],
    ...overrides,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("callGit diff", () => {
  it("reads a well-formed patch", async () => {
    reply({ files: [file()], truncated: false });
    const result = await callGit({ action: "fileDiff", path: "a.txt", mode: "head", context: "small" });
    expect(result).toEqual({
      ok: true,
      action: "diff",
      diff: {
        files: [
          {
            path: "a.txt",
            origPath: null,
            change: "modified",
            binary: false,
            hunks: [{ index: 0, header: "@@ -1,2 +1,2 @@", lines: LINES }],
          },
        ],
        truncated: false,
      },
    });
  });

  it("rejects a hunk whose index does not match its position", async () => {
    reply({ files: [file({ hunks: [{ index: 3, header: "@@ -1 +1 @@", lines: [] }] })] });
    expect(await callGit({ action: "fileDiff", path: "a.txt", mode: "head", context: "small" })).toEqual({
      ok: false,
      error: "invalid diff reply",
      code: "failed",
    });
  });

  it("rejects a changed line without a usable line number", async () => {
    reply({ files: [file({ hunks: [{ index: 0, header: "@@ -1 +1 @@", lines: [{ kind: "add", text: "x", new: 0 }] }] })] });
    expect(await callGit({ action: "fileDiff", path: "a.txt", mode: "head", context: "small" })).toMatchObject({
      ok: false,
      error: "invalid diff reply",
    });
  });

  it("rejects an unknown change kind and a missing origPath", async () => {
    reply({ files: [file({ change: "copied" })] });
    expect(await callGit({ action: "fileDiff", path: "a.txt", mode: "head", context: "small" })).toMatchObject({
      ok: false,
    });
    reply({ files: [{ ...file(), origPath: undefined }] });
    expect(await callGit({ action: "fileDiff", path: "a.txt", mode: "head", context: "small" })).toMatchObject({
      ok: false,
    });
  });
});