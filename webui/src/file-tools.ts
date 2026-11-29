// Which pi tool calls touch a file: the write family and the look-only family,
// plus the key that makes two spellings of one path one file. Shared by the
// turn file card (diff per file) and the activity summary ("编辑 N 个文件").

/** Tools that write to a file: pi's edit/write plus edit variants. */
export const MUTATING_TOOLS: ReadonlySet<string> = new Set(["edit", "write", "multi_edit"]);

/** Tools that only look at files: reading one, or listing a directory/tree. */
export const VIEW_TOOLS: ReadonlySet<string> = new Set(["read", "grep", "find", "ls"]);

/** Dedupe key: tools may report the same Windows path in either case. */
export function pathKey(path: string): string {
  return path.replaceAll("\\", "/").toLowerCase();
}