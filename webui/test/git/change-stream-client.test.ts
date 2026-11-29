// The page side of the repository change stream: it is a fetch stream rather
// than an EventSource, so the access token travels in a header, heartbeats are
// ignored, an `unavailable` frame is final and a dropped socket is retried.
import { afterEach, describe, expect, it, vi } from "vitest";
import { watchGitChanges } from "../../src/git/api.ts";

const encoder = new TextEncoder();

/** One streamed response whose body yields `chunks` verbatim. */
function stream(chunks: string[]): Response {
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
        controller.close();
      },
    }),
    { status: 200 },
  );
}

/**
 * Serve the queued responses in order and record each request's init. A call
 * past the queue hangs, which is how a live connection looks to the reader.
 */
function stubResponses(responses: Response[]): { calls: RequestInit[] } {
  const calls: RequestInit[] = [];
  vi.stubGlobal("fetch", (_url: string, init?: RequestInit) => {
    calls.push(init ?? {});
    const next = responses.shift();
    if (next === undefined) return new Promise<Response>(() => {});
    return Promise.resolve(next);
  });
  return { calls };
}

async function waitFor(done: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!done()) {
    if (Date.now() > deadline) throw new Error("condition not met in time");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

const frame = (event: string, payload: unknown): string => `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("watchGitChanges", () => {
  it("sends the page token as a header and reports change frames", async () => {
    vi.stubGlobal("location", { search: "?token=abc" });
    const { calls } = stubResponses([stream([": ping\n\n", frame("change", {}), frame("change", {})])]);
    const changes: number[] = [];
    const close = watchGitChanges({
      onChange: () => changes.push(changes.length),
      onUnavailable: () => {},
    });
    await waitFor(() => changes.length === 2);
    close();
    expect(calls[0]?.headers).toEqual({ "x-pi-token": "abc" });
  });

  it("sends no token header when the page was opened without one", async () => {
    const { calls } = stubResponses([stream([frame("change", {})])]);
    const close = watchGitChanges({ onChange: () => {}, onUnavailable: () => {} });
    await waitFor(() => calls.length === 1);
    close();
    expect(calls[0]?.headers).toEqual({});
  });

  it("stops at an unavailable frame and reports it once", async () => {
    const { calls } = stubResponses([stream([frame("unavailable", { error: "not a git repository", code: "not-a-repo" })])]);
    const seen: [string, string][] = [];
    const close = watchGitChanges({
      onChange: () => {},
      onUnavailable: (error, code) => seen.push([error, code]),
    });
    await waitFor(() => seen.length === 1);
    // The stream is final, so no retry may be scheduled after it.
    await new Promise((resolve) => setTimeout(resolve, 50));
    close();
    expect(seen).toEqual([["not a git repository", "not-a-repo"]]);
    expect(calls).toHaveLength(1);
  });

  it("reopens the stream after it drops", async () => {
    const { calls } = stubResponses([stream([]), stream([frame("change", {})])]);
    const changes: number[] = [];
    const close = watchGitChanges({
      onChange: () => changes.push(changes.length),
      onUnavailable: () => {},
    });
    await waitFor(() => changes.length === 1, 10_000);
    close();
    expect(calls).toHaveLength(2);
  });
});