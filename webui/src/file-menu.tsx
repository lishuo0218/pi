// Right-click menu of a file-tree row and the delete confirmation that follows
// it: the preview entry, the inline rename / create entry points, the path
// copies, revealing the entry in Explorer, and the recycle-bin delete.
// Module-level state, so a row inside the tree recursion opens the menu without
// a callback from above.
import { useSyncExternalStore } from "preact/compat";
import type { JSX } from "preact";
import { ContextMenu, type ContextMenuItem } from "./context-menu";
import { deleteEntry, revealEntry } from "./file-ops";
import {
  beginCreate,
  beginRename,
  bumpTreeRevision,
} from "./file-tree-edits";
import { splitPath } from "./path-label";
import { pathDragPath } from "./path-drag";
import { closePreviewUnder, openPreview } from "./preview-target";

/** What a menu acts on: a row's cwd-relative path ("" for the tree root). */
export type FileMenuTarget = { path: string; name: string; dir: boolean };

/** Toast sink of the running app; errors show there and stay until dismissed. */
type Toast = (text: string, err?: boolean) => void;

let menu: { x: number; y: number; target: FileMenuTarget } | null = null;
let pendingDelete: FileMenuTarget | null = null;
let version = 0;
const listeners = new Set<() => void>();

function notify(): void {
  version += 1;
  for (const fn of listeners) fn();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Open the row menu at the mouse; the opening event must not reach the page. */
export function openFileMenu(event: MouseEvent, target: FileMenuTarget): void {
  event.preventDefault();
  event.stopPropagation();
  menu = { x: event.clientX, y: event.clientY, target };
  notify();
}

function closeMenu(): void {
  if (menu === null) return;
  menu = null;
  notify();
}

async function copy(text: string, done: string, onToast?: Toast): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    onToast?.(done);
  } catch {
    onToast?.("复制失败", true);
  }
}

/** The row's context menu; renders nothing while closed. */
export function FileMenu({ cwd, onToast }: { cwd: string; onToast?: Toast }): JSX.Element | null {
  useSyncExternalStore(subscribe, () => version);
  if (menu === null) return null;
  const target = menu.target;
  const isRoot = target.path === "";
  const kind = target.dir ? "文件夹" : "文件";
  // A folder takes new entries directly; a file takes them in its own folder,
  // so the same two entries work on every row.
  const createParent = target.dir ? target.path : splitPath(target.path).dir;
  const items: ContextMenuItem[] = [];
  if (!target.dir) {
    items.push({ label: "打开预览", onPick: () => openPreview(target.path) });
  }
  // On a file the menu is one level up, so the labels say where the entry lands.
  const createHint = target.dir ? "" : "在此目录";
  items.push({ label: `${createHint}新建文件…`, onPick: () => beginCreate(createParent, false) });
  items.push({ label: `${createHint}新建文件夹…`, onPick: () => beginCreate(createParent, true) });
  if (!isRoot) {
    items.push({
      label: "重命名…",
      onPick: () => beginRename(target.path, target.name),
    });
  }
  items.push({
    label: "复制路径",
    onPick: () => void copy(pathDragPath(cwd, target.path), "已复制路径", onToast),
  });
  if (!isRoot) {
    items.push({ label: "复制相对路径", onPick: () => void copy(target.path, "已复制相对路径", onToast) });
  }
  items.push({ label: `复制${kind}名`, onPick: () => void copy(target.name, "已复制名称", onToast) });
  items.push({
    label: "在资源管理器中显示",
    onPick: () => {
      void revealEntry(target.path).then((error) => {
        if (error !== null) onToast?.(error, true);
      });
    },
  });
  if (!isRoot) {
    items.push({
      label: "删除",
      danger: true,
      onPick: () => {
        pendingDelete = target;
        notify();
      },
    });
  }
  return <ContextMenu x={menu.x} y={menu.y} items={items} onClose={closeMenu} />;
}

/** Confirmation of a pending delete; the entry goes to the recycle bin. */
export function FileDeleteDialog({ onToast }: { onToast?: Toast }): JSX.Element | null {
  useSyncExternalStore(subscribe, () => version);
  if (pendingDelete === null) return null;
  const target = pendingDelete;
  const cancel = (): void => {
    pendingDelete = null;
    notify();
  };
  const confirm = (): void => {
    pendingDelete = null;
    notify();
    void deleteEntry(target.path).then((error) => {
      if (error !== null) {
        onToast?.(error, true);
        return;
      }
      closePreviewUnder(target.path);
      bumpTreeRevision();
      onToast?.(`已移入回收站：${target.name}`);
    });
  };
  return (
    <div class="modal-mask">
      <div class="modal" onKeyDown={(e) => e.key === "Escape" && cancel()}>
        <div class="modal-title">删除{target.dir ? "文件夹" : "文件"}？</div>
        <div class="modal-message">「{target.name}」会移到系统回收站，需要时可以从回收站恢复。</div>
        <div class="modal-actions">
          <button class="btn-stop" onClick={cancel} autoFocus>
            取消
          </button>
          <button class="btn-send" onClick={confirm}>
            删除
          </button>
        </div>
      </div>
    </div>
  );
}