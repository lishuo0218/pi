// The page side of the Git view's commit detail: a reply is taken only when the
// commit, its stats, its file list and its message body are all well formed.
// The reply is a wire boundary, so a missing field is an error reply.
import { afterEach, describe, expect, it, vi } from "vitest";
import { callGit } from "../../src/git/api.ts";

function stubReply(body: unknown): void {
  vi.stubGlobal("fetch", () => Promise.resolve(new Response(JSON.stringify(body), { status: 200 })));
}

const COMMIT = {
  sha: "a".repeat(40),
  short: "aaaaaaa",
  author: "Test",
  date: "2024-01-01 10:00",
  subject: "subject",
  parents: [],
  refs: [],
};

const STATS = { files: 1, add: 2, del: 1 };

function detail(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { commit: COMMIT, stats: STATS, files: [{ path: "a.txt", add: 2, del: 1 }], body: "", ...overrides };
}

function reply(value: Record<string, unknown>): void {
  stubReply({ ok: true, action: "detail", detail: value });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("callGit commitDetail", () => {
  it("reads the message body with the file list", async () => {
    reply(detail({ body: "why it changed\n\n- one" }));
    const res = await callGit({ action: "commitDetail", sha: "a".repeat(40) });
    if (!res.ok || res.action !== "detail") throw new Error("expected a detail reply");
    expect(res.detail.body).toBe("why it changed\n\n- one");
    expect(res.detail.files).toEqual([{ path: "a.txt", add: 2, del: 1 }]);
  });

  it("rejects a reply without a body", async () => {
    const withoutBody = detail();
    delete withoutBody.body;
    reply(withoutBody);
    expect((await callGit({ action: "commitDetail", sha: "a".repeat(40) })).ok).toBe(false);
  });

  it("rejects a body that is not a string", async () => {
    reply(detail({ body: 42 }));
    expect((await callGit({ action: "commitDetail", sha: "a".repeat(40) })).ok).toBe(false);
  });
});