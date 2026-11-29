// Page side of the Git view's API: every action is one POST /api/git, and the
// repository change stream is one SSE response read as a fetch body (a header
// can carry the token, and EventSource cannot set one). Replies are validated
// here (this is a wire boundary: the fields are unknown, not typed), so the
// store and the views only ever switch on checked shapes.
import type {
  GitCommit,
  GitCommitDetail,
  GitCommitFile,
  GitConflictKind,
  GitDiff,
  GitDiffChange,
  GitDiffFile,
  GitDiffHunk,
  GitDiffLine,
  GitErrorCode,
  GitFile,
  GitLineStats,
  GitOperation,
  GitRef,
  GitRefNames,
  GitRequest,
  GitResult,
  GitStatus,
} from "../../bridge/git/types";
import { tokenHeaders } from "../access-token";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function asString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

const CONFLICTS: ReadonlySet<string> = new Set<GitConflictKind>([
  "bothModified",
  "bothAdded",
  "bothDeleted",
  "deletedByUs",
  "deletedByThem",
  "addedByUs",
  "addedByThem",
]);

function parseConflict(value: unknown): GitConflictKind | null | undefined {
  if (value === null) return null;
  return typeof value === "string" && CONFLICTS.has(value) ? (value as GitConflictKind) : undefined;
}

function parseOperation(value: unknown): GitOperation | null | undefined {
  if (value === null) return null;
  if (!isRecord(value)) return undefined;
  const count = (raw: unknown): number | null | undefined =>
    raw === null ? null : typeof raw === "number" && Number.isInteger(raw) ? raw : undefined;
  switch (value.kind) {
    case "merge":
      return { kind: "merge" };
    case "bisect":
      return { kind: "bisect" };
    case "rebase": {
      const step = count(value.step);
      const total = count(value.total);
      const onto = value.onto;
      if (step === undefined || total === undefined) return undefined;
      if (onto !== null && typeof onto !== "string") return undefined;
      return { kind: "rebase", step, total, onto };
    }
    case "cherryPick":
    case "revert": {
      const remaining = count(value.remaining);
      if (remaining === undefined) return undefined;
      return { kind: value.kind, remaining };
    }
    default:
      return undefined;
  }
}

function parseLineStats(value: unknown): GitLineStats | null | undefined {
  if (value === null) return null;
  if (!isRecord(value)) return undefined;
  const { add, del } = value;
  if (add !== null && typeof add !== "number") return undefined;
  if (del !== null && typeof del !== "number") return undefined;
  return { add, del };
}

function parseFile(value: unknown): GitFile | null {
  if (!isRecord(value)) return null;
  const { path, origPath, index, worktree, untracked } = value;
  if (typeof path !== "string" || typeof index !== "string" || typeof worktree !== "string") return null;
  if (typeof untracked !== "boolean") return null;
  if (origPath !== null && typeof origPath !== "string") return null;
  const indexStats = parseLineStats(value.indexStats);
  const worktreeStats = parseLineStats(value.worktreeStats);
  if (indexStats === undefined || worktreeStats === undefined) return null;
  const conflict = parseConflict(value.conflict);
  if (conflict === undefined) return null;
  return { path, origPath, index, worktree, untracked, conflict, indexStats, worktreeStats };
}

function parseStatus(value: unknown): GitStatus | null {
  if (!isRecord(value) || !Array.isArray(value.files)) return null;
  const { root, branch, upstream, detached, ahead, behind, unborn } = value;
  if (typeof root !== "string" || typeof detached !== "boolean" || typeof unborn !== "boolean") return null;
  if (typeof ahead !== "number" || typeof behind !== "number") return null;
  if (branch !== null && typeof branch !== "string") return null;
  if (upstream !== null && typeof upstream !== "string") return null;
  const operation = parseOperation(value.operation);
  if (operation === undefined) return null;
  const files: GitFile[] = [];
  for (const entry of value.files) {
    const file = parseFile(entry);
    if (file !== null) files.push(file);
  }
  return { root, branch, detached, upstream, ahead, behind, unborn, operation, files };
}

function parseCommits(value: unknown): GitCommit[] | null {
  if (!Array.isArray(value)) return null;
  const commits: GitCommit[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) continue;
    const { sha, short, author, date, subject, refs } = entry;
    if (typeof sha !== "string" || typeof short !== "string" || typeof author !== "string") continue;
    if (typeof date !== "string" || typeof subject !== "string") continue;
    const parents = parseStrings(entry.parents);
    commits.push({ sha, short, author, date, subject, parents, refs: parseRefs(refs) });
  }
  return commits;
}

function parseStrings(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item !== "");
}

function parseRefNames(value: unknown): GitRefNames | null {
  if (!isRecord(value)) return null;
  return { local: parseStrings(value.local), remote: parseStrings(value.remote), tag: parseStrings(value.tag) };
}

function parseCommitFiles(value: unknown): GitCommitFile[] {
  if (!Array.isArray(value)) return [];
  const files: GitCommitFile[] = [];
  for (const entry of value) {
    if (!isRecord(entry) || typeof entry.path !== "string") continue;
    const add = entry.add;
    const del = entry.del;
    files.push({
      path: entry.path,
      add: typeof add === "number" ? add : null,
      del: typeof del === "number" ? del : null,
    });
  }
  return files;
}

function parseCommitDetail(value: unknown): GitCommitDetail | null {
  if (!isRecord(value)) return null;
  const commit = parseCommits([value.commit]);
  const stats = value.stats;
  if (commit === null || commit[0] === undefined || !isRecord(stats)) return null;
  const { files, add, del } = stats;
  if (typeof files !== "number" || typeof add !== "number" || typeof del !== "number") return null;
  const body = asString(value.body);
  if (body === null) return null;
  return { commit: commit[0], stats: { files, add, del }, files: parseCommitFiles(value.files), body };
}

function parseRefs(value: unknown): GitRef[] {
  if (!Array.isArray(value)) return [];
  const refs: GitRef[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) continue;
    const { kind, name } = entry;
    if (typeof name !== "string" || name === "") continue;
    if (kind !== "branch" && kind !== "remote" && kind !== "tag") continue;
    refs.push({ kind, name });
  }
  return refs;
}

function asChange(value: unknown): GitDiffChange | null {
  switch (value) {
    case "added":
    case "deleted":
    case "modified":
    case "renamed":
      return value;
    default:
      return null;
  }
}

/** A line number the pane shows in a gutter. */
function asLineNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : null;
}

function parseDiffLine(value: unknown): GitDiffLine | null {
  if (!isRecord(value) || typeof value.text !== "string") return null;
  if (value.kind === "note") return { kind: "note", text: value.text };
  if (value.kind === "add") {
    const next = asLineNumber(value.new);
    return next === null ? null : { kind: "add", text: value.text, new: next };
  }
  if (value.kind === "del") {
    const old = asLineNumber(value.old);
    return old === null ? null : { kind: "del", text: value.text, old };
  }
  if (value.kind === "ctx") {
    const old = asLineNumber(value.old);
    const next = asLineNumber(value.new);
    return old === null || next === null ? null : { kind: "ctx", text: value.text, old, new: next };
  }
  return null;
}

function parseDiffHunk(value: unknown, position: number): GitDiffHunk | null {
  if (!isRecord(value) || value.index !== position || typeof value.header !== "string") return null;
  if (!Array.isArray(value.lines)) return null;
  const lines: GitDiffLine[] = [];
  for (const entry of value.lines) {
    const line = parseDiffLine(entry);
    if (line === null) return null;
    lines.push(line);
  }
  return { index: position, header: value.header, lines };
}

function parseDiffFile(value: unknown): GitDiffFile | null {
  if (!isRecord(value) || typeof value.path !== "string" || typeof value.binary !== "boolean") return null;
  if (!Array.isArray(value.hunks)) return null;
  const change = asChange(value.change);
  const origPath = value.origPath;
  if (change === null) return null;
  if (origPath !== null && typeof origPath !== "string") return null;
  const hunks: GitDiffHunk[] = [];
  for (const entry of value.hunks) {
    const hunk = parseDiffHunk(entry, hunks.length);
    if (hunk === null) return null;
    hunks.push(hunk);
  }
  return { path: value.path, origPath, change, binary: value.binary, hunks };
}

function parseDiff(value: unknown): GitDiff | null {
  if (!isRecord(value) || !Array.isArray(value.files)) return null;
  const files: GitDiffFile[] = [];
  for (const entry of value.files) {
    const file = parseDiffFile(entry);
    if (file === null) return null;
    files.push(file);
  }
  return { files, truncated: value.truncated === true };
}

function parseErrorCode(value: unknown): GitErrorCode {
  switch (value) {
    case "invalid-request":
    case "not-a-repo":
    case "git-missing":
    case "index-locked":
    case "timeout":
      return value;
    default:
      return "failed";
  }
}

/** Validate the bridge's reply into a GitResult; never an unchecked cast. */
function parseResult(data: unknown): GitResult {
  if (!isRecord(data)) return { ok: false, error: "invalid reply from bridge", code: "failed" };
  if (data.ok === false) {
    const error = asString(data.error) ?? "git failed";
    return { ok: false, error, code: parseErrorCode(data.code) };
  }
  if (data.ok !== true) return { ok: false, error: "invalid reply from bridge", code: "failed" };
  switch (data.action) {
    case "status": {
      const status = parseStatus(data.status);
      return status !== null
        ? { ok: true, action: "status", status }
        : { ok: false, error: "invalid status reply", code: "failed" };
    }
    case "diff": {
      const diff = parseDiff(data.diff);
      return diff === null
        ? { ok: false, error: "invalid diff reply", code: "failed" }
        : { ok: true, action: "diff", diff };
    }
    case "commits": {
      const commits = parseCommits(data.commits);
      if (commits === null) return { ok: false, error: "invalid log reply", code: "failed" };
      return { ok: true, action: "commits", commits, hasMore: data.hasMore === true };
    }
    case "refs": {
      const refs = parseRefNames(data.refs);
      return refs === null
        ? { ok: false, error: "invalid refs reply", code: "failed" }
        : { ok: true, action: "refs", refs };
    }
    case "detail": {
      const detail = parseCommitDetail(data.detail);
      return detail === null
        ? { ok: false, error: "invalid commit detail reply", code: "failed" }
        : { ok: true, action: "detail", detail };
    }
    case "message": {
      const message = asString(data.message);
      return message === null
        ? { ok: false, error: "invalid message reply", code: "failed" }
        : { ok: true, action: "message", message };
    }
    case "done":
      return { ok: true, action: "done", output: asString(data.output) ?? "" };
    default:
      return { ok: false, error: "unknown reply from bridge", code: "failed" };
  }
}

/** Run one validated git action against the attached session's workspace. */
export async function callGit(request: GitRequest): Promise<GitResult> {
  let res: Response;
  try {
    res = await fetch("/api/git", {
      method: "POST",
      headers: { "content-type": "application/json", ...tokenHeaders() },
      body: JSON.stringify(request),
    });
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error), code: "failed" };
  }
  if (!res.ok) return { ok: false, error: `请求失败（${res.status}）`, code: "failed" };
  try {
    return parseResult(await res.json());
  } catch {
    return { ok: false, error: "invalid reply from bridge", code: "failed" };
  }
}

/** One frame of the draft stream; the bridge owns the shape. */
type DraftFrame =
  | { type: "snapshot"; text: string }
  | { type: "done"; message: string }
  | { type: "error"; error: string; code: GitErrorCode };

/** Parse one SSE frame; null for comments, keep-alives and unknown shapes. */
function parseDraftFrame(raw: string): DraftFrame | null {
  const data = raw
    .split("\n")
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trim())
    .join("\n");
  if (data === "") return null;
  let value: unknown;
  try {
    value = JSON.parse(data);
  } catch {
    return null;
  }
  if (!isRecord(value)) return null;
  if (value.type === "snapshot" && typeof value.text === "string") return { type: "snapshot", text: value.text };
  if (value.type === "done" && typeof value.message === "string") return { type: "done", message: value.message };
  if (value.type === "error" && typeof value.error === "string") {
    return { type: "error", error: value.error, code: parseErrorCode(value.code) };
  }
  return null;
}

/**
 * The page's copy is Simplified Chinese; the drafted message follows it, so a
 * translated UI changes this line and the matching rules in the bridge.
 */
const UI_LANGUAGE = "zh";

/**
 * Ask for an AI commit message, delivering the text as it arrives: the reply is
 * a stream of snapshots, so the box fills while the model writes. Aborting
 * `signal` stops the model run and leaves the text received so far in place.
 */
export async function streamGitDraft(handlers: {
  onSnapshot: (text: string) => void;
  signal: AbortSignal;
}): Promise<GitResult> {
  let res: Response;
  try {
    res = await fetch(`/api/git/draft?lang=${UI_LANGUAGE}`, {
      method: "POST",
      headers: tokenHeaders(),
      signal: handlers.signal,
    });
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error), code: "failed" };
  }
  if (!res.ok || res.body === null) return { ok: false, error: `请求失败（${res.status}）`, code: "failed" };
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let end = buffer.indexOf("\n\n");
      while (end >= 0) {
        const frame = parseDraftFrame(buffer.slice(0, end));
        buffer = buffer.slice(end + 2);
        if (frame !== null) {
          if (frame.type === "snapshot") handlers.onSnapshot(frame.text);
          else if (frame.type === "done") return { ok: true, action: "message", message: frame.message };
          else return { ok: false, error: frame.error, code: frame.code };
        }
        end = buffer.indexOf("\n\n");
      }
    }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error), code: "failed" };
  }
  return { ok: false, error: "生成中断", code: "failed" };
}

export type ChangeHandlers = {
  /** Something in the repository moved; refetch what is on screen. */
  onChange: () => void;
  /** The stream has no repository to watch (or none can be resolved). */
  onUnavailable: (error: string, code: GitErrorCode) => void;
};

/** One frame of the repository change stream: its event name and JSON body. */
function parseChangeFrame(raw: string): { event: string; data: unknown } | null {
  let event = "message";
  const data: string[] = [];
  for (const line of raw.split("\n")) {
    // Comment lines (`: ping` heartbeats) and `retry:` carry no event.
    if (line.startsWith("event:")) event = line.slice(6).trim();
    else if (line.startsWith("data:")) data.push(line.slice(5).trim());
  }
  if (data.length === 0) return null;
  let value: unknown;
  try {
    value = JSON.parse(data.join("\n"));
  } catch {
    return null;
  }
  return { event, data: value };
}

/** What one read of the stream ended with: the bridge gave up, or the socket did. */
type StreamEnd = "unavailable" | "dropped";

/**
 * Read one connection to the change stream until it ends. `unavailable` is
 * final (the directory is not a repository); anything else is retried, which is
 * what EventSource did for us before the token moved into a header.
 */
async function readChanges(handlers: ChangeHandlers, signal: AbortSignal): Promise<StreamEnd> {
  let res: Response;
  try {
    res = await fetch("/api/git/events", { headers: tokenHeaders(), signal });
  } catch {
    return "dropped";
  }
  if (!res.ok) {
    // A 4xx cannot heal by reconnecting (a wrong token, a route the bridge does
    // not serve): report it, or the Git view would spin forever in silence.
    if (res.status >= 400 && res.status < 500) {
      handlers.onUnavailable(`无法连接 Git 事件流（${res.status}）`, "failed");
      return "unavailable";
    }
    return "dropped";
  }
  if (res.body === null) return "dropped";
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let end = buffer.indexOf("\n\n");
      while (end >= 0) {
        const frame = parseChangeFrame(buffer.slice(0, end));
        buffer = buffer.slice(end + 2);
        end = buffer.indexOf("\n\n");
        if (frame === null) continue;
        if (frame.event === "change") {
          handlers.onChange();
          continue;
        }
        if (frame.event === "unavailable") {
          // Bridge-controlled frame, but a malformed body must not break the
          // listener: an unknown error is still a repository that cannot be read.
          const record = isRecord(frame.data) ? frame.data : {};
          handlers.onUnavailable(asString(record.error) ?? "not a git repository", parseErrorCode(record.code));
          return "unavailable";
        }
      }
    }
  } catch {
    return "dropped";
  } finally {
    void reader.cancel().catch(() => undefined);
  }
  return "dropped";
}

/** Wait before reopening the stream; the bridge's own `retry:` hint is this value. */
const STREAM_RETRY_MS = 3_000;

/** Resolve after `ms`, or as soon as `signal` aborts (the caller checks it). */
function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
  });
}

/** Follow repository changes; returns a function that closes the stream. */
export function watchGitChanges(handlers: ChangeHandlers): () => void {
  const controller = new AbortController();
  const follow = async (): Promise<void> => {
    while (!controller.signal.aborted) {
      const end = await readChanges(handlers, controller.signal);
      if (end === "unavailable" || controller.signal.aborted) return;
      await sleep(STREAM_RETRY_MS, controller.signal);
    }
  };
  void follow();
  return () => controller.abort();
}
