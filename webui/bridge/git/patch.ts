// Parsing of git's unified patch text for the Git view. One pass splits a patch
// into files and hunks while keeping the raw lines (a hunk write rebuilds the
// exact patch git printed, so the page can name nothing but a hunk index); a
// second pass numbers the lines and describes the file for the pane.
import type { GitDiffChange, GitDiffFile, GitDiffHunk, GitDiffLine } from "./types.ts";

/** One hunk as git printed it: its header and its body lines with markers. */
export type RawHunk = { header: string; oldStart: number; newStart: number; lines: string[] };

/** One file as git printed it: the lines before its first hunk, then the hunks. */
export type RawFile = { header: string[]; hunks: RawHunk[] };

const HUNK_RE = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;
/** Any patch section starts this way; `diff --cc` (merge) included. */
const FILE_RE = /^diff --/;

/**
 * Split a patch into files and hunks, keeping every raw line. Blank lines carry
 * nothing (`git apply` treats them as separators) and only appear between file
 * sections, so dropping them is safe.
 */
export function splitPatch(text: string): RawFile[] {
  const files: RawFile[] = [];
  let file: RawFile | null = null;
  let hunk: RawHunk | null = null;
  for (const line of text.split("\n")) {
    if (line === "" || line === "\r") continue;
    if (FILE_RE.test(line)) {
      file = { header: [line], hunks: [] };
      files.push(file);
      hunk = null;
      continue;
    }
    const match = HUNK_RE.exec(line);
    if (match !== null) {
      if (file === null) {
        file = { header: [], hunks: [] };
        files.push(file);
      }
      hunk = { header: line, oldStart: Number(match[1]), newStart: Number(match[2]), lines: [] };
      file.hunks.push(hunk);
      continue;
    }
    if (hunk !== null) hunk.lines.push(line);
    else if (file !== null) file.header.push(line);
  }
  return files;
}

/** Parse a patch into the files, hunks and numbered lines the pane renders. */
export function parseDiff(text: string): GitDiffFile[] {
  return splitPatch(text).map(fileOf);
}

/** Decode a path git may have quoted (`"a/sp ace\tname"`) into its real name. */
function unquoteGitPath(raw: string): string {
  if (!raw.startsWith("\"")) return raw;
  const close = raw.lastIndexOf("\"");
  const body = close > 0 ? raw.slice(1, close) : raw.slice(1);
  const bytes: number[] = [];
  const push = (text: string): void => {
    for (const byte of Buffer.from(text, "utf-8")) bytes.push(byte);
  };
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]!;
    if (ch !== "\\") {
      push(ch);
      continue;
    }
    const escape = body[i + 1];
    if (escape === undefined) break;
    i += 1;
    switch (escape) {
      case "n":
        bytes.push(10);
        break;
      case "t":
        bytes.push(9);
        break;
      case "r":
        bytes.push(13);
        break;
      case "b":
        bytes.push(8);
        break;
      case "f":
        bytes.push(12);
        break;
      case "v":
        bytes.push(11);
        break;
      case "a":
        bytes.push(7);
        break;
      case "\\":
        bytes.push(92);
        break;
      case "\"":
        bytes.push(34);
        break;
      default: {
        if (escape < "0" || escape > "7") {
          push(escape);
          break;
        }
        // Octal escape: git writes one per byte, and a UTF-8 path quotes every
        // non-ASCII byte this way, so the bytes are decoded together at the end.
        let digits = escape;
        while (digits.length < 3) {
          const next = body[i + 1];
          if (next === undefined || next < "0" || next > "7") break;
          digits += next;
          i += 1;
        }
        bytes.push(Number.parseInt(digits, 8));
      }
    }
  }
  return Buffer.from(bytes).toString("utf-8");
}

/** Strip git's `a/` or `b/` prefix once; a path without it stays as-is. */
function stripPrefix(path: string, prefix: string): string {
  return path.startsWith(`${prefix}/`) ? path.slice(prefix.length + 1) : path;
}

/** The path of a `---`/`+++` line; null for `/dev/null`. */
function sidePath(value: string, prefix: string): string | null {
  const decoded = unquoteGitPath(value);
  return decoded === "/dev/null" ? null : stripPrefix(decoded, prefix);
}

/** Index just past the closing quote of a quoted token, or -1. */
function quotedEnd(text: string): number {
  for (let i = 1; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === "\\") {
      i += 1;
      continue;
    }
    if (ch === "\"") return i + 1;
  }
  return -1;
}

/**
 * Paths of a `diff --git` line. `---`/`+++` lines are the reliable source; this
 * fallback only matters for changes git prints without them (a mode change, an
 * empty added file, a binary file). Such a line is ambiguous when a path holds
 * " b/", so the last separator wins: those changes keep the same path on both
 * sides.
 */
function diffLinePaths(rest: string): { old: string | null; new: string | null } {
  if (rest.startsWith("\"")) {
    const firstEnd = quotedEnd(rest);
    const second = firstEnd > 0 ? rest.slice(firstEnd).trimStart() : "";
    const secondEnd = second.startsWith("\"") ? quotedEnd(second) : -1;
    if (firstEnd > 0 && secondEnd > 0) {
      return {
        old: stripPrefix(unquoteGitPath(rest.slice(0, firstEnd)), "a"),
        new: stripPrefix(unquoteGitPath(second.slice(0, secondEnd)), "b"),
      };
    }
  }
  const at = rest.lastIndexOf(" b/");
  if (at > 0) {
    return { old: stripPrefix(rest.slice(0, at), "a"), new: stripPrefix(rest.slice(at + 1), "b") };
  }
  return { old: null, new: null };
}

type HeaderFacts = {
  oldPath: string | null | undefined;
  newPath: string | null | undefined;
  from: string | null;
  to: string | null;
  diffOld: string | null;
  diffNew: string | null;
  added: boolean;
  deleted: boolean;
  binary: boolean;
};

function headerFacts(header: string[]): HeaderFacts {
  const facts: HeaderFacts = {
    oldPath: undefined,
    newPath: undefined,
    from: null,
    to: null,
    diffOld: null,
    diffNew: null,
    added: false,
    deleted: false,
    binary: false,
  };
  for (const line of header) {
    if (line.startsWith("diff --git ")) {
      const paths = diffLinePaths(line.slice("diff --git ".length));
      facts.diffOld = paths.old;
      facts.diffNew = paths.new;
    } else if (line.startsWith("--- ")) {
      facts.oldPath = sidePath(line.slice(4), "a");
    } else if (line.startsWith("+++ ")) {
      facts.newPath = sidePath(line.slice(4), "b");
    } else if (line.startsWith("rename from ") || line.startsWith("copy from ")) {
      facts.from = unquoteGitPath(line.slice("rename from ".length));
    } else if (line.startsWith("rename to ") || line.startsWith("copy to ")) {
      facts.to = unquoteGitPath(line.slice("rename to ".length));
    } else if (line.startsWith("new file mode")) {
      facts.added = true;
    } else if (line.startsWith("deleted file mode")) {
      facts.deleted = true;
    } else if (line === "GIT binary patch" || line.startsWith("Binary files ")) {
      facts.binary = true;
    }
  }
  return facts;
}

/** One hunk with numbered lines; `\` notes keep git's own words. */
function hunkOf(raw: RawHunk, index: number): GitDiffHunk {
  const lines: GitDiffLine[] = [];
  let old = raw.oldStart;
  let next = raw.newStart;
  for (const line of raw.lines) {
    const marker = line[0];
    const body = line.slice(1);
    if (marker === "+") lines.push({ kind: "add", text: body, new: next++ });
    else if (marker === "-") lines.push({ kind: "del", text: body, old: old++ });
    else if (marker === " ") lines.push({ kind: "ctx", text: body, old: old++, new: next++ });
    // Everything else is a `\ No newline at end of file` note. A CRLF worktree
    // leaves a CR at the end of its lines, which would break the rendering, so
    // it is dropped here (the raw line stays intact for hunk writes).
    else lines.push({ kind: "note", text: line.replace(/\r$/, "") });
  }
  return { index, header: raw.header, lines };
}

/** Describe one raw file: its paths, what happened to it, and its numbered hunks. */
function fileOf(raw: RawFile): GitDiffFile {
  const facts = headerFacts(raw.header);
  const source = facts.from ?? facts.oldPath ?? facts.diffOld ?? null;
  const path = facts.newPath ?? facts.to ?? facts.diffNew ?? source ?? "";
  const origPath = source !== null && source !== path ? source : null;
  let change: GitDiffChange = "modified";
  if (facts.added || facts.oldPath === null) change = "added";
  else if (facts.deleted || facts.newPath === null) change = "deleted";
  else if (origPath !== null) change = "renamed";
  return { path, origPath, change, binary: facts.binary, hunks: raw.hunks.map(hunkOf) };
}