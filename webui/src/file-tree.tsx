// File browser for the agent's working directory: each folder is read from the
// bridge only when it is opened, so .git or node_modules cost nothing until
// asked for. Clicking a file opens it in the preview column; right-clicking a row
// opens file-menu.tsx (preview, rename, create, delete, copy, reveal). Rows also
// carry the path's git tracking state, read from the shared status snapshot, and
// can be dragged into the composer as an absolute path. Opening animates with the
// shared Collapse, but only once the listing is in hand: a folder that grew from
// a "reading" placeholder would animate to one height and then jump to another.
import { useEffect, useState } from "preact/hooks";
import { useSyncExternalStore } from "preact/compat";
import type { JSX } from "preact";
import { Collapse } from "./collapse";
import { FileIcon } from "./file-icon";
import { openPreview } from "./preview-target";
import { IconFolder, IconFolderOpen, IconRefresh } from "./icons";
import { repoPath, repoPrefix, treeStatus, type DirChange, type TrackMark } from "./git/tree-status";
import { tokenHeaders } from "./access-token";
import { pathDragPath, startPathDrag } from "./path-drag";
import { FileDeleteDialog, FileMenu, openFileMenu } from "./file-menu";
import {
  bumpTreeRevision,
  commitCreate,
  commitRename,
  endEdit,
  getTreeEdit,
  getTreeEditVersion,
  getTreeRevision,
  subscribeTreeEdits,
} from "./file-tree-edits";
import type { Theme } from "./theme";

type Entry = { name: string; dir: boolean };
type Listing = { entries: Entry[]; error?: string };
/** A folder's listing tagged with the tree revision it was read at. */
type CachedListing = { revision: number; listing: Listing };

/** One directory level from /api/list-dir. Wire input, so the shape is checked. */
async function listDir(path: string): Promise<Listing> {
  try {
    const res = await fetch("/api/list-dir", {
      method: "POST",
      headers: { "content-type": "application/json", ...tokenHeaders() },
      body: JSON.stringify({ path }),
    });
    if (!res.ok) return { entries: [], error: `无法读取目录（${res.status}）` };
    const data = (await res.json()) as { entries?: unknown; error?: unknown } | null;
    const raw = Array.isArray(data?.entries) ? data.entries : [];
    const entries: Entry[] = [];
    for (const item of raw) {
      const entry = item as { name?: unknown; dir?: unknown } | null;
      if (typeof entry?.name === "string" && typeof entry.dir === "boolean") {
        entries.push({ name: entry.name, dir: entry.dir });
      }
    }
    return typeof data?.error === "string" ? { entries, error: data.error } : { entries };
  } catch (error) {
    return { entries: [], error: error instanceof Error ? error.message : String(error) };
  }
}

/** Indent by depth; rows carry it inline because depth varies per node. */
function indent(depth: number): { paddingLeft: string } {
  return { paddingLeft: `${8 + depth * 12}px` };
}

/**
 * Stable identities for useSyncExternalStore: it re-subscribes whenever
 * `subscribe` changes, and this store stops and clears on its last unsubscribe,
 * so a fresh closure per render would reload the status in a loop.
 */
const subscribeTreeStatus = (callback: () => void): (() => void) => treeStatus.subscribe(callback);
const treeStatusVersion = (): number => treeStatus.version;

export function FileTree({
  cwd,
  theme,
  onToast,
}: {
  cwd: string | null;
  /** Picks the light or dark variant of each file icon. */
  theme: Theme;
  /** Shown when a menu action fails; successful ones report themselves. */
  onToast?: (text: string, err?: boolean) => void;
}): JSX.Element {
  useSyncExternalStore(subscribeTreeStatus, treeStatusVersion);
  // Every listing in hand belongs to the working directory it was read in, so a
  // different session's cwd rebuilds the tree (the root row's `key`) instead of
  // listing the old project under paths the bridge now resolves in the new one.
  useEffect(() => {
    if (cwd === null) return;
    void treeStatus.refresh();
  }, [cwd]);
  // Path from the repository top level to the browsed directory; null when the
  // working directory is not inside a repository (no marks to show).
  const root = treeStatus.root;
  const prefix = cwd === null || root === null ? null : repoPrefix(root, cwd);
  return (
    <section class="side-section tree-section">
      <div class="side-section-head">
        <span class="side-section-title">文件</span>
        <button
          class="side-refresh"
          data-tip="重新读取目录与 git 状态"
          aria-label="刷新目录"
          onClick={() => bumpTreeRevision()}
        >
          <IconRefresh size={14} />
        </button>
      </div>
      {cwd === null ? (
        <div class="side-empty">pi 启动后这里会显示工作目录的文件。</div>
      ) : (
        <div class="tree-scroll">
          <ul class="tree-list">
            <DirNode
              key={cwd}
              name={cwdName(cwd)}
              path=""
              depth={0}
              tip={cwd}
              theme={theme}
              cwd={cwd}
              prefix={prefix}
              initiallyOpen
            />
          </ul>
        </div>
      )}
      {cwd === null ? null : (
        <>
          <FileMenu cwd={cwd} onToast={onToast} />
          <FileDeleteDialog onToast={onToast} />
        </>
      )}
    </section>
  );
}

/** Tooltip of a directory dot: the strongest pending change underneath it. */
function dotTitle(change: DirChange): string {
  switch (change) {
    case "conflict":
      return "目录内有冲突文件";
    case "worktree":
      return "目录内有未暂存改动";
    case "staged":
      return "目录内仅有已暂存改动";
    case "untracked":
      return "目录内仅有未跟踪文件";
  }
}

/** Last path segment of the working directory, for the tree root label. */
function cwdName(cwd: string): string {
  const parts = cwd.replace(/[\\/]+$/, "").split(/[\\/]/);
  return parts.at(-1) || cwd;
}

/**
 * Inline name input that stands in for a tree row: Enter applies the name, Esc
 * or a click elsewhere drops the edit, and a rejected name keeps the input open
 * with the reason under it.
 */
function NameInput({
  depth,
  initial,
  placeholder,
  onCommit,
}: {
  depth: number;
  initial: string;
  placeholder: string;
  /** Applies the name; resolves to the reason it was refused, or null. */
  onCommit: (name: string) => Promise<string | null>;
}): JSX.Element {
  const [value, setValue] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  // A committed or cancelled edit unmounts this input, so only the error arm
  // sets state back.
  const commit = (): void => {
    void onCommit(value).then((message) => {
      if (message !== null) setError(message);
    });
  };
  return (
    <div class="tree-edit" style={indent(depth)}>
      <input
        class="tree-input"
        value={value}
        placeholder={placeholder}
        autoFocus
        onInput={(e) => {
          setValue((e.target as HTMLInputElement).value);
          setError(null);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit();
          if (e.key === "Escape") endEdit();
        }}
        onBlur={() => endEdit()}
      />
      {error === null ? null : <div class="tree-edit-error">{error}</div>}
    </div>
  );
}

function DirNode({
  name,
  path,
  depth,
  tip,
  theme,
  cwd,
  prefix,
  initiallyOpen = false,
}: {
  name: string;
  path: string;
  depth: number;
  /** Full path the row shows on hover; defaults to the name. */
  tip?: string;
  theme: Theme;
  /** pi's working directory; tree paths are relative to it. */
  cwd: string;
  /** Repo-relative path of the browsed directory, or null outside a repo. */
  prefix: string | null;
  initiallyOpen?: boolean;
}): JSX.Element {
  // `wanted` is what the row asks for, `open` when the animation may start: the
  // two differ only while a folder that has to be read again is being opened.
  const [wanted, setWanted] = useState(initiallyOpen);
  const [open, setOpen] = useState(initiallyOpen);
  const [cached, setCached] = useState<CachedListing | null>(null);
  useSyncExternalStore(subscribeTreeEdits, getTreeEditVersion);
  const edit = getTreeEdit();
  const renaming = edit !== null && edit.kind === "rename" && edit.path === path ? edit : null;
  // A new entry asked for inside this folder opens it, so the input has a place
  // even when the folder was collapsed.
  const creating = edit !== null && edit.kind === "create" && edit.parent === path ? edit : null;
  useEffect(() => {
    if (creating !== null) setWanted(true);
  }, [creating]);
  // A listing read before the last change on disk is stale: it still renders
  // (a re-read must not blank an open folder) but it cannot open a closed one.
  const fresh = cached !== null && cached.revision === getTreeRevision();
  const listing = cached === null ? null : cached.listing;
  // Only a closed row needs a spinner: an open folder says "读取中…" in place.
  const loading = wanted && !open && !fresh;
  useEffect(() => {
    if (!wanted) {
      setOpen(false);
      return;
    }
    if (fresh) {
      // Listing in hand: this is where a closed folder starts its expand.
      setOpen(true);
      return;
    }
    let live = true;
    const revision = getTreeRevision();
    void listDir(path).then((result) => {
      if (live) setCached({ revision, listing: result });
    });
    return () => {
      live = false;
    };
  }, [wanted, fresh]);
  const change = prefix === null ? null : treeStatus.dirMark(repoPath(prefix, path));
  return (
    <li class="tree-node">
      {renaming === null ? (
        <button
          class="tree-row"
          style={indent(depth)}
          data-tip={tip ?? name}
          draggable
          onDragStart={(e) => startPathDrag(e, pathDragPath(cwd, path))}
          onClick={() => setWanted(!wanted)}
          onContextMenu={(e) => openFileMenu(e, { path, name, dir: true })}
        >
          <FolderGlyph open={open} loading={loading} />
          <span class="tree-name">{name}</span>
          {change === null ? null : <span class={`tree-dot ${change}`} data-tip={dotTitle(change)} />}
        </button>
      ) : (
        <NameInput
          depth={depth}
          initial={name}
          placeholder="文件夹名"
          onCommit={(next) => commitRename(renaming, next)}
        />
      )}
      <Collapse open={open}>
        <DirChildren path={path} depth={depth + 1} listing={listing} theme={theme} cwd={cwd} prefix={prefix} />
        {creating === null ? null : (
          <ul class="tree-list">
            <li class="tree-node">
              <NameInput
                depth={depth + 1}
                initial=""
                placeholder={creating.dir ? "新文件夹名" : "新文件名"}
                onCommit={(next) => commitCreate(creating, next)}
              />
            </li>
          </ul>
        )}
      </Collapse>
    </li>
  );
}

/**
 * The folder's icon slot: shut and open folder plus a spinner stacked in one
 * 14px box, cross-fading on opacity, so a toggle never snaps between glyphs.
 * While the listing is being read only the spinner is shown.
 */
function FolderGlyph({ open, loading }: { open: boolean; loading: boolean }): JSX.Element {
  return (
    <span class="tree-glyph">
      <span class={!loading && !open ? "on" : undefined}>
        <IconFolder size={14} />
      </span>
      <span class={!loading && open ? "on" : undefined}>
        <IconFolderOpen size={14} />
      </span>
      <span class={`spinner${loading ? " on" : ""}`} />
    </span>
  );
}

/** One folder level's rows; the listing itself is read (and kept) by DirNode. */
function DirChildren({
  path,
  depth,
  listing,
  theme,
  cwd,
  prefix,
}: {
  path: string;
  depth: number;
  listing: Listing | null;
  theme: Theme;
  cwd: string;
  prefix: string | null;
}): JSX.Element {
  // Only the root, which opens on the first paint, has nothing to show yet.
  if (listing === null) {
    return (
      <div class="tree-note" style={indent(depth)}>
        读取中…
      </div>
    );
  }
  if (listing.error !== undefined) {
    return (
      <div class="tree-note err" style={indent(depth)}>
        {listing.error}
      </div>
    );
  }
  if (listing.entries.length === 0) {
    return (
      <div class="tree-note" style={indent(depth)}>
        （空目录）
      </div>
    );
  }
  return (
    <ul class="tree-list">
      {listing.entries.map((entry) => {
        const childPath = path === "" ? entry.name : `${path}/${entry.name}`;
        if (entry.dir) {
          return (
            <DirNode
              key={entry.name}
              name={entry.name}
              path={childPath}
              depth={depth}
              theme={theme}
              cwd={cwd}
              prefix={prefix}
            />
          );
        }
        return (
          <li key={entry.name} class="tree-node">
            <FileRow
              name={entry.name}
              path={childPath}
              depth={depth}
              theme={theme}
              cwd={cwd}
              prefix={prefix}
            />
          </li>
        );
      })}
    </ul>
  );
}

function FileRow({
  name,
  path,
  depth,
  theme,
  cwd,
  prefix,
}: {
  name: string;
  path: string;
  depth: number;
  theme: Theme;
  cwd: string;
  prefix: string | null;
}): JSX.Element {
  useSyncExternalStore(subscribeTreeEdits, getTreeEditVersion);
  const edit = getTreeEdit();
  const renaming = edit !== null && edit.kind === "rename" && edit.path === path ? edit : null;
  if (renaming !== null) {
    return (
      <NameInput depth={depth} initial={name} placeholder="文件名" onCommit={(next) => commitRename(renaming, next)} />
    );
  }
  return (
    <button
      class="tree-row file-row"
      style={indent(depth)}
      data-tip={path}
      draggable
      onDragStart={(e) => startPathDrag(e, pathDragPath(cwd, path))}
      onClick={() => openPreview(path)}
      onContextMenu={(e) => openFileMenu(e, { path, name, dir: false })}
    >
      <FileIcon path={path} theme={theme} />
      <span class="tree-name">{name}</span>
      <FileBadges mark={prefix === null ? null : treeStatus.mark(repoPath(prefix, path))} />
    </button>
  );
}

/**
 * Row-end badges for a path's pending change: the staged letter first, then the
 * worktree letter. An untracked path gets a single U, a conflicted one a single
 * !, because neither side is meaningful there.
 */
function FileBadges({ mark }: { mark: TrackMark | null }): JSX.Element | null {
  if (mark === null) return null;
  if (mark.conflict) {
    return (
      <span class="tree-badges">
        <Badge tone="conflict" letter="!" />
      </span>
    );
  }
  if (mark.untracked) {
    return (
      <span class="tree-badges">
        <Badge tone="untracked" letter="U" />
      </span>
    );
  }
  if (mark.staged === null && mark.worktree === null) return null;
  return (
    <span class="tree-badges">
      {mark.staged === null ? null : <Badge tone="staged" letter={mark.staged} />}
      {mark.worktree === null ? null : <Badge tone="worktree" letter={mark.worktree} />}
    </span>
  );
}

function Badge({ tone, letter }: { tone: "staged" | "worktree" | "untracked" | "conflict"; letter: string }): JSX.Element {
  return <span class={`tree-badge ${tone}`}>{letter}</span>;
}