// Inline edit of the file tree (a row being renamed, a folder waiting for a new
// entry) plus the revision counter that makes every opened folder read itself
// again after a change on disk. Module-level, same reason as preview-target.ts:
// the rows sit inside a recursion, so a shared store beats passing callbacks
// down through DirNode and DirChildren.
import { createEntry, renameEntry } from "./file-ops";
import { treeStatus } from "./git/tree-status";
import { movePreview } from "./preview-target";

/** The edit the tree is showing; a rename holds the row, a create its folder. */
export type TreeEdit =
  | { kind: "rename"; path: string; name: string }
  | { kind: "create"; parent: string; dir: boolean };

let edit: TreeEdit | null = null;
let revision = 0;
let version = 0;
const listeners = new Set<() => void>();

function notify(): void {
  version += 1;
  for (const fn of listeners) fn();
}

/** Subscribe the tree rows; the version is their reactivity key. */
export function subscribeTreeEdits(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Bumped on every edit or disk change, so rows re-render. */
export function getTreeEditVersion(): number {
  return version;
}

/** The edit in progress, or null. */
export function getTreeEdit(): TreeEdit | null {
  return edit;
}

/** Bumped after a change on disk; every mounted folder re-reads its listing. */
export function getTreeRevision(): number {
  return revision;
}

/** Re-read every opened folder (and its git marks) after a change on disk. */
export function bumpTreeRevision(): void {
  revision += 1;
  void treeStatus.refresh();
  notify();
}

/** Rename the row at `path`, showing the current name in the input. */
export function beginRename(path: string, name: string): void {
  edit = { kind: "rename", path, name };
  notify();
}

/** Ask for a new entry inside folder `parent` ("" for the working directory). */
export function beginCreate(parent: string, dir: boolean): void {
  edit = { kind: "create", parent, dir };
  notify();
}

/** Drop the edit; the row goes back to its normal rendering. */
export function endEdit(): void {
  if (edit === null) return;
  edit = null;
  notify();
}

/** `path` with its last segment replaced by `name`. */
function siblingPath(path: string, name: string): string {
  const slash = path.lastIndexOf("/");
  return (slash === -1 ? "" : path.slice(0, slash + 1)) + name;
}

/** Rename the pending row; an error stays with the open input. */
export async function commitRename(rename: Extract<TreeEdit, { kind: "rename" }>, name: string): Promise<string | null> {
  const error = await renameEntry(rename.path, name);
  if (error !== null) return error;
  if (name !== rename.name) movePreview(rename.path, siblingPath(rename.path, name));
  endEdit();
  bumpTreeRevision();
  return null;
}

/** Create the pending entry; an error stays with the open input. */
export async function commitCreate(create: Extract<TreeEdit, { kind: "create" }>, name: string): Promise<string | null> {
  const error = await createEntry(create.parent, name, create.dir);
  if (error !== null) return error;
  endEdit();
  bumpTreeRevision();
  return null;
}