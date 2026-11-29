// Display model of the Git diff pane: the structured files of a patch become one
// flat list of fixed-height rows for the virtual scroller, each change block is
// paired into left/right rows (or kept as single unified lines), long context
// runs fold, and search hits are found per patch row so a jump survives folds and
// collapsed files.
import type { GitDiffFile, GitDiffLine } from "../../bridge/git/types";
import type { DiffLayout } from "./diff-prefs";

/**
 * One row of the pane. `file`, `hunk` and `row` name the patch line an item
 * shows, which is what a search hit points at.
 */
export type DiffItem =
  | { kind: "file"; file: number }
  | { kind: "binary"; file: number }
  | { kind: "hunk"; file: number; hunk: number; header: string }
  | { kind: "note"; file: number; hunk: number; text: string }
  | { kind: "line"; file: number; hunk: number; row: number }
  | { kind: "duo"; file: number; hunk: number; del: number | null; add: number | null }
  | { kind: "fold"; file: number; hunk: number; id: string; count: number };

/** One match inside a patch line; `row` indexes that hunk's lines. */
export type DiffHit = { file: number; hunk: number; row: number; start: number; length: number };

/** Runs of context longer than this fold; shorter ones stay inline. */
const FOLD_MIN = 10;
/** Context lines kept visible at each end of a folded run. */
const FOLD_KEEP = 3;

/** Everything a row shows, in scroll order. */
export function buildItems(
  files: readonly GitDiffFile[],
  layout: DiffLayout,
  expanded: ReadonlySet<string> | "all",
  collapsed: ReadonlySet<number>,
): DiffItem[] {
  const items: DiffItem[] = [];
  files.forEach((file, index) => {
    items.push({ kind: "file", file: index });
    if (collapsed.has(index)) return;
    if (file.binary) {
      items.push({ kind: "binary", file: index });
      return;
    }
    for (const hunk of file.hunks) {
      items.push({ kind: "hunk", file: index, hunk: hunk.index, header: hunk.header });
      hunkItems(items, index, hunk.index, hunk.lines, layout, expanded);
    }
  });
  return items;
}

/** Rows of one hunk: context runs (foldable), notes, and the changed lines. */
function hunkItems(
  items: DiffItem[],
  file: number,
  hunk: number,
  lines: readonly GitDiffLine[],
  layout: DiffLayout,
  expanded: ReadonlySet<string> | "all",
): void {
  let run = 0;
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (line === undefined) break;
    if (line.kind === "ctx") {
      let end = index;
      while (end < lines.length && lines[end]?.kind === "ctx") end += 1;
      contextItems(items, file, hunk, index, end, layout, expanded, `f${file}.${hunk}.${run}`);
      run += 1;
      index = end;
      continue;
    }
    if (line.kind === "note") {
      items.push({ kind: "note", file, hunk, text: line.text });
      index += 1;
      continue;
    }
    if (layout === "unified") {
      items.push({ kind: "line", file, hunk, row: index });
      index += 1;
      continue;
    }
    if (line.kind === "add") {
      items.push({ kind: "duo", file, hunk, del: null, add: index });
      index += 1;
      continue;
    }
    // A change block is git's deletions followed by its additions, so pairing
    // them by position puts the old text left and the new text right.
    let dels = index;
    while (dels < lines.length && lines[dels]?.kind === "del") dels += 1;
    let adds = dels;
    while (adds < lines.length && lines[adds]?.kind === "add") adds += 1;
    const pairs = Math.max(dels - index, adds - dels);
    for (let step = 0; step < pairs; step += 1) {
      items.push({
        kind: "duo",
        file,
        hunk,
        del: index + step < dels ? index + step : null,
        add: dels + step < adds ? dels + step : null,
      });
    }
    index = adds;
  }
}

/** A run of unchanged lines, folded down to its head and tail when it is long. */
function contextItems(
  items: DiffItem[],
  file: number,
  hunk: number,
  from: number,
  to: number,
  layout: DiffLayout,
  expanded: ReadonlySet<string> | "all",
  id: string,
): void {
  const push = (start: number, end: number): void => {
    for (let row = start; row < end; row += 1) {
      items.push(
        layout === "split"
          ? { kind: "duo", file, hunk, del: row, add: row }
          : { kind: "line", file, hunk, row },
      );
    }
  };
  const count = to - from;
  if (count <= FOLD_MIN || expanded === "all" || expanded.has(id)) {
    push(from, to);
    return;
  }
  push(from, from + FOLD_KEEP);
  items.push({ kind: "fold", file, hunk, id, count: count - FOLD_KEEP * 2 });
  push(to - FOLD_KEEP, to);
}

/** Row key search hits and rendered rows share. */
export function rowKey(file: number, hunk: number, row: number): string {
  return `${file}:${hunk}:${row}`;
}

/**
 * Cap on collected hits. A one-letter search over a large patch would otherwise
 * build tens of thousands of marks on every keystroke; the find bar says the
 * count is cut so the cap is never mistaken for the whole result.
 */
export const HIT_LIMIT = 2000;

/** Result of one search: the hits in patch order, and whether the cap cut them. */
export type DiffHitScan = { hits: DiffHit[]; limited: boolean };

/** Every match of `query` in patch content, in patch order, up to HIT_LIMIT. */
export function findHits(
  files: readonly GitDiffFile[],
  query: string,
  opts: { caseSensitive: boolean; regex: boolean },
): DiffHitScan {
  if (query === "") return { hits: [], limited: false };
  let pattern: RegExp;
  try {
    pattern = new RegExp(
      opts.regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
      opts.caseSensitive ? "g" : "gi",
    );
  } catch {
    return { hits: [], limited: false };
  }
  const hits: DiffHit[] = [];
  for (const [fileIndex, file] of files.entries()) {
    for (const hunk of file.hunks) {
      for (const [row, line] of hunk.lines.entries()) {
        if (line.kind === "note") continue;
        pattern.lastIndex = 0;
        let match = pattern.exec(line.text);
        while (match !== null) {
          if (match[0] === "") {
            // A pattern that can match nothing (`^\s*`) matches at the same index
            // forever; step one character so later hits on the line stay
            // reachable and contribute no mark of their own.
            pattern.lastIndex = match.index + 1;
          } else {
            hits.push({ file: fileIndex, hunk: hunk.index, row, start: match.index, length: match[0].length });
            if (hits.length >= HIT_LIMIT) return { hits, limited: true };
          }
          match = pattern.exec(line.text);
        }
      }
    }
  }
  return { hits, limited: false };
}

/**
 * Display index showing a hit, or -1 when a fold or a collapsed file hides it.
 * Only the rows of the hit's own hunk are compared, so a jump over a large patch
 * stays cheap.
 */
export function itemOf(items: readonly DiffItem[], hit: DiffHit): number {
  // Rows are grouped by file in patch order, so the file's first row is a binary
  // search away; scanning from there keeps a jump cheap in a large patch.
  let low = 0;
  let high = items.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    const item = items[mid];
    // The read is in range; only the unchecked index type adds `undefined`.
    if (item !== undefined && item.file < hit.file) low = mid + 1;
    else high = mid;
  }
  for (let index = low; index < items.length; index += 1) {
    const item = items[index];
    if (item === undefined || item.file !== hit.file) break;
    if (item.kind === "line" && item.hunk === hit.hunk && item.row === hit.row) return index;
    if (item.kind === "duo" && item.hunk === hit.hunk && (item.del === hit.row || item.add === hit.row)) {
      return index;
    }
  }
  return -1;
}

/** Added and removed line counts of a whole patch. */
export function diffStats(files: readonly GitDiffFile[]): { add: number; del: number } {
  let add = 0;
  let del = 0;
  for (const file of files) {
    for (const hunk of file.hunks) {
      for (const line of hunk.lines) {
        if (line.kind === "add") add += 1;
        else if (line.kind === "del") del += 1;
      }
    }
  }
  return { add, del };
}
