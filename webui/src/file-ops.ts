// Client side of /api/file-ops: the file tree's create, rename, recycle-bin
// delete and reveal. Each call resolves to an error message for the toast, or
// null when the operation went through.
import { tokenHeaders } from "./access-token";

export type FileOpRequest =
  | { action: "create"; path: string; name: string; dir: boolean }
  | { action: "rename"; path: string; name: string }
  | { action: "delete"; path: string }
  | { action: "reveal"; path: string };

/** Wire reply from /api/file-ops, so the shape is checked before use. */
async function callFileOp(request: FileOpRequest): Promise<string | null> {
  try {
    const res = await fetch("/api/file-ops", {
      method: "POST",
      headers: { "content-type": "application/json", ...tokenHeaders() },
      body: JSON.stringify(request),
    });
    if (!res.ok) return `操作失败（${res.status}）`;
    const data = (await res.json()) as { ok?: unknown; error?: unknown } | null;
    if (typeof data?.error === "string") return data.error;
    return data?.ok === true ? null : "无法识别的操作结果";
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/** Create an empty file, or a folder when `dir`, inside `parent`. */
export function createEntry(parent: string, name: string, dir: boolean): Promise<string | null> {
  return callFileOp({ action: "create", path: parent, name, dir });
}

/** Rename the entry at `path` to a sibling called `name`. */
export function renameEntry(path: string, name: string): Promise<string | null> {
  return callFileOp({ action: "rename", path, name });
}

/** Send the entry at `path` to the recycle bin. */
export function deleteEntry(path: string): Promise<string | null> {
  return callFileOp({ action: "delete", path });
}

/** Show `path` selected in a Windows Explorer window. */
export function revealEntry(path: string): Promise<string | null> {
  return callFileOp({ action: "reveal", path });
}