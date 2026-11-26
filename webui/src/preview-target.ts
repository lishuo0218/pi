// File open in the preview column. Module-level (same pattern as pi-cwd.ts) so
// the file tree, the tool cards and a turn's changed-files card can open a
// preview without threading a callback through the message tree. Every open
// bumps `seq`, because reopening a path after closing it should read the file
// again.
import { relativeToCwd } from "./path-label";
import { getPiCwd } from "./pi-cwd";

/** Display diff for the preview column, with what it covers. */
export type PreviewDiff = {
  text: string;
  /** Shown in the head and the footer: a turn's changes, or a single call's. */
  label: string;
};

export type PreviewRequest = {
  path: string;
  seq: number;
  /** When present the column opens on these changes, not the file content. */
  diff?: PreviewDiff;
};

let current: PreviewRequest | null = null;
let seq = 0;
const listeners = new Set<() => void>();

/** The open preview request, or null when the column is closed. */
export function getPreviewRequest(): PreviewRequest | null {
  return current;
}

/** Open the preview column on `path` (cwd-relative or absolute); `diff` starts it on changes. */
export function openPreview(path: string, diff?: PreviewDiff): void {
  seq += 1;
  current = diff === undefined ? { path, seq } : { path, seq, diff };
  for (const fn of listeners) fn();
}

/**
 * `path` as the tree writes it (cwd-relative, forward slashes). A preview opened
 * from a tool card carries the absolute path pi reported, so the entry-following
 * helpers below normalize before comparing.
 */
function treePath(path: string): string {
  const cwd = getPiCwd();
  return (cwd === null ? null : relativeToCwd(path, cwd)) ?? path;
}

/**
 * Where `path` sits relative to the entry `entry`: itself (""), inside it
 * ("/rest"), or nowhere (null).
 */
function relativeToEntry(path: string, entry: string): string | null {
  if (path === entry) return "";
  return path.startsWith(`${entry}/`) ? path.slice(entry.length) : null;
}

/**
 * Follow a rename: when the open file is `from`, or sits inside the folder
 * `from`, the request moves to the same place under `to`.
 */
export function movePreview(from: string, to: string): void {
  if (current === null) return;
  const rest = relativeToEntry(treePath(current.path), from);
  if (rest === null) return;
  seq += 1;
  current = { ...current, path: `${to}${rest}`, seq };
  for (const fn of listeners) fn();
}

/** Close the preview when the open file is `path` or sits inside that folder. */
export function closePreviewUnder(path: string): void {
  if (current === null || relativeToEntry(treePath(current.path), path) === null) return;
  current = null;
  for (const fn of listeners) fn();
}

/** Close the preview column. */
export function closePreview(): void {
  if (current === null) return;
  current = null;
  for (const fn of listeners) fn();
}

/** Subscribe to preview changes; returns an unsubscribe function. */
export function onPreviewChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}