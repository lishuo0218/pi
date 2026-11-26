// File operations behind the side panel's file browser: create an empty file or
// folder, rename an entry, delete one to the recycle bin, and reveal a path in
// Windows Explorer. Paths go through the same containment guard as the read
// endpoints, so nothing outside the pi working directory can be touched, and
// the working directory itself can be neither renamed nor deleted.
import { execFile } from "node:child_process";
import { lstat, mkdir, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { scopePath } from "./cwd-path.ts";
import { recyclePath } from "./recycle-bin.ts";

/** Reply the page shows as a toast on the error arm. */
export type FileOpResult = { ok: true } | { error: string };

const OK: FileOpResult = { ok: true };

/** Why a page-supplied entry name is unusable; null when it is fine. */
function nameError(name: string): string | null {
  if (name === "") return "名称不能为空";
  if (name === "." || name === "..") return "名称无效";
  if (name !== name.trim()) return "名称首尾不能有空格";
  if (/[/\\:*?"<>|\u0000-\u001f]/.test(name)) return "名称包含非法字符";
  return null;
}

/** True when something already occupies `path`. */
async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** A wire field that must be a string; null when the page sent something else. */
function stringField(request: Record<string, unknown>, key: string): string | null {
  const value = request[key];
  return typeof value === "string" ? value : null;
}

// Wire input: `{ action: "create", path, name, dir }`, where `path` is the
// folder that receives the entry ("" for the working directory).
async function create(request: Record<string, unknown>, cwd: string): Promise<FileOpResult> {
  const path = stringField(request, "path");
  const name = stringField(request, "name");
  const dir = request.dir;
  if (path === null || name === null || typeof dir !== "boolean") return { error: "请求无效" };
  const bad = nameError(name);
  if (bad !== null) return { error: bad };
  const parent = await scopePath(cwd, path);
  if (parent.kind === "error") return { error: parent.error };
  const target = join(parent.path, name);
  if (await exists(target)) return { error: "已存在同名文件或文件夹" };
  try {
    // "wx" makes the write itself refuse a path that appeared in between.
    if (dir) await mkdir(target);
    else await writeFile(target, "", { flag: "wx" });
    return OK;
  } catch (error) {
    return { error: message(error) };
  }
}

// Wire input: `{ action: "rename", path, name }`. Only the name changes, so the
// entry stays in its folder and cannot escape the working directory.
async function renameEntry(request: Record<string, unknown>, cwd: string): Promise<FileOpResult> {
  const path = stringField(request, "path");
  const name = stringField(request, "name");
  if (path === null || name === null) return { error: "请求无效" };
  if (path === "") return { error: "不能重命名工作目录" };
  const bad = nameError(name);
  if (bad !== null) return { error: bad };
  const source = await scopePath(cwd, path);
  if (source.kind === "error") return { error: source.error };
  const target = join(dirname(source.path), name);
  // A case-only rename ("foo.ts" → "Foo.ts") names the same file on Windows, so
  // the existence check would refuse the one case rename exists for.
  if (target.toLowerCase() !== source.path.toLowerCase() && (await exists(target))) {
    return { error: "已存在同名文件或文件夹" };
  }
  try {
    await rename(source.path, target);
    return OK;
  } catch (error) {
    return { error: message(error) };
  }
}

// Wire input: `{ action: "delete", path }`. A symlink is unlinked as a file, so
// deleting it cannot take the directory it points at.
async function remove(request: Record<string, unknown>, cwd: string): Promise<FileOpResult> {
  const path = stringField(request, "path");
  if (path === null) return { error: "请求无效" };
  if (path === "") return { error: "不能删除工作目录" };
  const target = await scopePath(cwd, path);
  if (target.kind === "error") return { error: target.error };
  try {
    const info = await lstat(target.path);
    await recyclePath(target.path, info.isDirectory());
    return OK;
  } catch (error) {
    return { error: message(error) };
  }
}

// Wire input: `{ action: "reveal", path }`.
async function reveal(request: Record<string, unknown>, cwd: string): Promise<FileOpResult> {
  const path = stringField(request, "path");
  if (path === null) return { error: "请求无效" };
  const target = await scopePath(cwd, path);
  if (target.kind === "error") return { error: target.error };
  if (process.platform !== "win32") return { error: "仅支持 Windows 资源管理器" };
  // Explorer's exit status says nothing: it returns a non-zero code even when
  // the window opens, so the callback's error is ignored on purpose.
  await new Promise<void>((resolvePromise) => {
    execFile("explorer.exe", [`/select,${target.path}`], () => resolvePromise());
  });
  return OK;
}

/** Run one file operation from the page against the working directory. */
export async function handleFileOps(body: unknown, cwd: string): Promise<FileOpResult> {
  // Wire input, so the tagged action is checked before anything is dispatched.
  const request = body as Record<string, unknown> | null;
  if (request === null || typeof request !== "object") return { error: "请求无效" };
  switch (request.action) {
    case "create":
      return create(request, cwd);
    case "rename":
      return renameEntry(request, cwd);
    case "delete":
      return remove(request, cwd);
    case "reveal":
      return reveal(request, cwd);
    default:
      return { error: "未知操作" };
  }
}