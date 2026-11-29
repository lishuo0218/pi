// Files the agent changed in this session, grouped by turn (one per user
// message) with the lines each edit added/removed. Derived from the tool store
// so nothing extra has to be wired for hydration after a session switch or a
// page reload.
import { formatLineDiff } from "./diff-engine";
import { toolPathArg } from "./path-label";
import type { ToolExecution, ToolStore, TurnInfo } from "./tool-store";

/** One file in one turn, with that turn's line counts and display diff. */
export type SessionFile = {
  path: string;
  /** Lines added in this turn. */
  added: number;
  /** Lines removed in this turn (writes carry no old text). */
  removed: number;
  /** The turn's display diff for this path: every change of the turn, in order. */
  diff: string;
};

/** One turn's changed files; index 0 holds calls made before any user message. */
export type SessionTurn = TurnInfo & {
  files: SessionFile[];
  added: number;
  removed: number;
};

export type SessionFiles = {
  turns: SessionTurn[];
};

/** Tools that write to a file: pi's edit/write plus edit variants. */
const MUTATING_TOOLS = new Set(["edit", "write", "multi_edit"]);

/** Dedupe key: tools may report the same Windows path in either case. */
function pathKey(path: string): string {
  return path.replaceAll("\\", "/").toLowerCase();
}

/** Line counts of a pi display diff: "+" rows added, "-" rows removed. */
function diffLines(diff: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const line of diff.split("\n")) {
    if (line.startsWith("+")) added++;
    else if (line.startsWith("-")) removed++;
  }
  return { added, removed };
}

/** Line count of file content; a trailing newline does not start a line. */
function contentLines(content: string): number {
  if (content === "") return 0;
  return content.split("\n").length - (content.endsWith("\n") ? 1 : 0);
}

/** Lines one execution contributes; a running edit has no diff yet. */
function execLines(exec: ToolExecution): { added: number; removed: number } {
  if (exec.diff !== undefined) return diffLines(exec.diff);
  // pi's write result carries no diff, so only the written lines are known.
  if (exec.toolName === "write" && typeof exec.args.content === "string") {
    return { added: contentLines(exec.args.content), removed: 0 };
  }
  return { added: 0, removed: 0 };
}

/**
 * Display diff of one execution; a write has no result diff, so its content
 * becomes an all-added block (same row format, one parser for both).
 */
function execDiff(exec: ToolExecution): string {
  if (exec.diff !== undefined) return exec.diff;
  if (exec.toolName === "write" && typeof exec.args.content === "string") {
    return formatLineDiff("", exec.args.content);
  }
  return "";
}

/**
 * Append one change to a file's turn diff. A skip row between the parts keeps
 * two edits apart instead of letting their line numbers read as one hunk.
 */
const PART_SEPARATOR = "\n...\n";

/** Last result per store, keyed by the store's version counter. */
const cache = new WeakMap<ToolStore, { version: number; files: SessionFiles }>();

/**
 * Files changed in the session grouped by turn. Cached by the tool store's
 * version: the stream re-renders on every token, and recomputing the diffs of
 * every edit of every turn per token is the same work over and over.
 */
export function sessionFiles(tools: ToolStore): SessionFiles {
  const cached = cache.get(tools);
  if (cached !== undefined && cached.version === tools.version) return cached.files;
  const files = computeSessionFiles(tools);
  cache.set(tools, { version: tools.version, files });
  return files;
}

function computeSessionFiles(tools: ToolStore): SessionFiles {
  const turns = new Map<number, SessionTurn>();
  // Diffs accumulate as parts and are joined once: `current += next` would copy
  // the whole turn diff for every further edit of the same file.
  const filesByKey = new Map<string, { file: SessionFile; parts: string[] }>();
  for (const exec of tools.executions.values()) {
    if (!MUTATING_TOOLS.has(exec.toolName)) continue;
    const path = toolPathArg(exec.args);
    if (path === null) continue;
    const { index } = exec.turn;
    let turn = turns.get(index);
    if (turn === undefined) {
      turn = { ...exec.turn, files: [], added: 0, removed: 0 };
      turns.set(index, turn);
    }
    const key = `${index}:${pathKey(path)}`;
    let entry = filesByKey.get(key);
    if (entry === undefined) {
      const file: SessionFile = { path, added: 0, removed: 0, diff: "" };
      entry = { file, parts: [] };
      filesByKey.set(key, entry);
      turn.files.push(file);
    }
    const lines = execLines(exec);
    entry.file.added += lines.added;
    entry.file.removed += lines.removed;
    const diff = execDiff(exec);
    if (diff !== "") entry.parts.push(diff);
    turn.added += lines.added;
    turn.removed += lines.removed;
  }
  for (const { file, parts } of filesByKey.values()) {
    if (parts.length > 0) file.diff = parts.join(PART_SEPARATOR);
  }
  return {
    turns: [...turns.values()].sort((a, b) => a.index - b.index),
  };
}