// Session files named by the browser. Both session commands (pin, delete) go
// through this check, so the containment and suffix rule lives in one place.
import { scopePath } from "./cwd-path.ts";

/**
 * Session file from browser input: a `.jsonl` inside the sessions root after
 * realpath. A resolved-prefix test alone accepted symlinks and, on Windows, a
 * differently-cased path to the same file. Both checked operations (pin,
 * delete) need the file to exist, so realpath failing is a refusal too.
 */
export async function scopedSessionFile(
  root: string,
  path: unknown,
): Promise<{ kind: "ok"; path: string } | { kind: "error"; error: string }> {
  if (typeof path !== "string" || path === "") return { kind: "error", error: "会话路径不能为空" };
  const scoped = await scopePath(root, path);
  if (scoped.kind === "error" || !scoped.path.toLowerCase().endsWith(".jsonl")) {
    return { kind: "error", error: "路径不在会话目录内" };
  }
  return scoped;
}
