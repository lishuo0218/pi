// Diff pane of the Git view: one virtual list of fixed-height rows over the
// structured patch (side-by-side or unified), sticky file headers, hunk headers
// with their stage/discard buttons, foldable context runs, and a find bar that
// jumps between hits.
import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { JSX } from "preact";
import type { GitDiffFile, GitDiffLine } from "../../bridge/git/types";
import { diffWords, type WordSeg } from "../diff-engine";
import { langForPath, lineHtml, markedLineHtml, type LineRun } from "../highlight";
import { useVirtualLines } from "../virtual-lines";
import { buildItems, diffStats, findHits, HIT_LIMIT, itemOf, rowKey, type DiffHit, type DiffItem } from "./diff-rows";
import { getGitDiffLayout, onGitDiffLayoutChange, setGitDiffLayout, type DiffLayout } from "./diff-prefs";

/** Fixed row height of the pane; the virtual scroller depends on it. */
const LINE_HEIGHT = 22;
/** Pane narrower than this cannot show two columns; the split view falls back. */
const SPLIT_MIN = 720;
/** Lines longer than this skip syntax highlighting. */
const MAX_HIGHLIGHT = 4000;

/**
 * One side of a side-by-side row scrolls horizontally on its own; mirroring the
 * offset onto its partner keeps the two halves of that row aligned. Both halves
 * are a fixed 50% of the pane, so a long line never widens the split.
 */
function syncHalf(event: JSX.TargetedEvent<HTMLDivElement>): void {
  const half = event.currentTarget;
  const partner = half.nextElementSibling ?? half.previousElementSibling;
  if (partner === null || !partner.classList.contains("gv-half")) return;
  partner.scrollLeft = Math.min(half.scrollLeft, partner.scrollWidth - partner.clientWidth);
}

/** Buttons of one hunk (stage, unstage or discard); null hides the column. */
export type HunkActions = (hunk: number) => JSX.Element | null;

export type GitDiffViewProps = {
  files: readonly GitDiffFile[];
  /** Row actions per hunk; the commit view has none. */
  hunkActions?: HunkActions | null;
  /** File to scroll to; `path: null` means the top. A new `seq` scrolls again. */
  focus?: { path: string | null; seq: number } | null;
  /** File at the top of the viewport, for the caller's file list highlight. */
  onVisibleFile?: (path: string | null) => void;
};

/** Patch line at `row` of `hunk`; a hunk's `index` is its position in the file. */
function lineAt(files: readonly GitDiffFile[], file: number, hunk: number, row: number): GitDiffLine | undefined {
  return files[file]?.hunks[hunk]?.lines[row];
}

/** A copy of `set` with `key` added or removed. */
function toggled<T>(set: ReadonlySet<T>, key: T): Set<T> {
  const next = new Set(set);
  if (!next.delete(key)) next.add(key);
  return next;
}

/** Hits of one line, by position. */
type Mark = { start: number; end: number; index: number };

/** Runs of one line split at the search hits, so the active hit can stand out. */
function markRuns(text: string, marks: readonly Mark[], active: number): LineRun[] {
  const runs: LineRun[] = [];
  let at = 0;
  for (const mark of marks) {
    if (mark.start > at) runs.push({ text: text.slice(at, mark.start), cls: null });
    runs.push({
      text: text.slice(mark.start, mark.end),
      cls: mark.index === active ? "search-hit current" : "search-hit",
    });
    at = mark.end;
  }
  if (at < text.length) runs.push({ text: text.slice(at), cls: null });
  return runs;
}

/** Highlighted HTML of one line, with search hits or word-level change runs. */
function codeHtml(
  text: string,
  lang: string | undefined,
  marks: readonly Mark[] | undefined,
  active: number,
  words: WordSeg[] | null,
  kind: "add" | "del" | null,
): string {
  const plain = text.length > MAX_HIGHLIGHT ? undefined : lang;
  if (marks !== undefined) return markedLineHtml(text, plain, markRuns(text, marks, active));
  return lineHtml(text, plain, words, kind);
}

/** Directory and file name of a repo path, for the dimmed prefix of a header. */
function splitPath(path: string): { dir: string; name: string } {
  const cut = path.lastIndexOf("/");
  return cut < 0 ? { dir: "", name: path } : { dir: path.slice(0, cut + 1), name: path.slice(cut + 1) };
}

export function GitDiffView({ files, hunkActions = null, focus = null, onVisibleFile }: GitDiffViewProps): JSX.Element {
  const [layoutPref, setLayoutPref] = useState<DiffLayout>(getGitDiffLayout);
  useEffect(() => onGitDiffLayoutChange(() => setLayoutPref(getGitDiffLayout())), []);

  const [width, setWidth] = useState(0);
  const [expanded, setExpanded] = useState<ReadonlySet<string> | "all">(() => new Set<string>());
  const [collapsed, setCollapsed] = useState<ReadonlySet<number>>(() => new Set<number>());
  /** File at the top of the list, and whether its own header has scrolled away. */
  const [pinned, setPinned] = useState<{ file: number; top: number; shown: boolean } | null>(null);
  const [query, setQuery] = useState("");
  const [regex, setRegex] = useState(false);
  const [matchCase, setMatchCase] = useState(false);
  const [findOpen, setFindOpen] = useState(false);
  const [current, setCurrent] = useState(0);

  const scrollOf = useRef<HTMLDivElement | null>(null);
  const frame = useRef(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const wordsCache = useRef(new Map<string, [WordSeg[], WordSeg[]] | null>());
  const jumped = useRef<DiffHit | null>(null);
  const focused = useRef(-1);

  const layout: DiffLayout = width > 0 && layoutPref === "split" && width < SPLIT_MIN ? "unified" : layoutPref;
  const items = useMemo(() => buildItems(files, layout, expanded, collapsed), [files, layout, expanded, collapsed]);
  const stats = useMemo(() => files.map((file) => diffStats([file])), [files]);
  const total = useMemo(() => diffStats(files), [files]);
  const langs = useMemo(() => files.map((file) => langForPath(file.path)), [files]);
  const virtual = useVirtualLines(items.length, false, LINE_HEIGHT, items);

  const scan = useMemo(
    () => findHits(files, query, { caseSensitive: matchCase, regex }),
    [files, query, matchCase, regex],
  );
  const hits = scan.hits;
  const marksByRow = useMemo(() => {
    const map = new Map<string, Mark[]>();
    hits.forEach((hit, index) => {
      const key = rowKey(hit.file, hit.hunk, hit.row);
      const mark = { start: hit.start, end: hit.start + hit.length, index };
      const list = map.get(key);
      if (list === undefined) map.set(key, [mark]);
      else list.push(mark);
    });
    return map;
  }, [hits]);
  const active = hits.length === 0 ? 0 : Math.min(current, hits.length - 1);

  const step = (delta: number): void => {
    if (hits.length === 0) return;
    setCurrent((previous) => (previous + delta + hits.length) % hits.length);
  };

  const setScroll = useCallback(
    (element: HTMLDivElement | null) => {
      virtual.scrollRef(element);
      scrollOf.current = element;
    },
    [virtual.scrollRef],
  );

  /** Last path reported to the caller, so it hears about a file once. */
  const reported = useRef<string | null | undefined>(undefined);

  /** Track the file above the viewport: pin its header, and tell the caller. */
  const syncVisible = useCallback(() => {
    const element = scrollOf.current;
    if (element === null || items.length === 0) return;
    let index = Math.min(items.length - 1, Math.max(0, Math.floor(element.scrollTop / LINE_HEIGHT)));
    while (index > 0 && items[index]?.kind !== "file") index -= 1;
    const item = items[index];
    const file = item !== undefined && item.kind === "file" ? item.file : 0;
    const top = index * LINE_HEIGHT;
    const shown = element.scrollTop >= top + LINE_HEIGHT;
    setPinned((previous) =>
      previous !== null && previous.file === file && previous.top === top && previous.shown === shown
        ? previous
        : { file, top, shown },
    );
    const path = files[file]?.path ?? null;
    if (reported.current === path) return;
    reported.current = path;
    onVisibleFile?.(path);
  }, [items, files, onVisibleFile]);

  const onScroll = useCallback(() => {
    if (frame.current !== 0) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      syncVisible();
    });
  }, [syncVisible]);

  useEffect(() => {
    const element = scrollOf.current;
    if (element === null) return;
    const observer = new ResizeObserver(() => setWidth(element.clientWidth));
    observer.observe(element);
    setWidth(element.clientWidth);
    return () => observer.disconnect();
  }, []);

  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  useEffect(() => {
    syncVisible();
  }, [items, syncVisible]);

  // A new patch starts folded, with every file open, and with no word cache.
  useEffect(() => {
    wordsCache.current = new Map();
    jumped.current = null;
    reported.current = undefined;
    setExpanded(new Set<string>());
    setCollapsed(new Set<number>());
    setCurrent(0);
  }, [files]);

  // A hit hidden by a fold or a collapsed file opens both, then jumps to it.
  useEffect(() => {
    const hit = hits[active];
    if (hit === undefined) {
      jumped.current = null;
      return;
    }
    const index = itemOf(items, hit);
    if (index < 0) {
      setExpanded("all");
      setCollapsed((previous) => (previous.has(hit.file) ? toggled(previous, hit.file) : previous));
      return;
    }
    if (jumped.current === hit) return;
    jumped.current = hit;
    virtual.scrollToIndex(index);
  }, [hits, active, items, virtual]);

  // A file click in the commit detail scrolls its header to the top of the pane.
  useEffect(() => {
    if (focus === null || focused.current === focus.seq) return;
    focused.current = focus.seq;
    const element = scrollOf.current;
    if (element === null) return;
    const index =
      focus.path === null
        ? 0
        : items.findIndex((item) => item.kind === "file" && files[item.file]?.path === focus.path);
    if (index < 0) return;
    element.scrollTop = index * LINE_HEIGHT;
    syncVisible();
  }, [focus, items, files, syncVisible]);

  // Capture phase: Esc closes the find bar, Ctrl+F opens it, Enter steps.
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f") {
        event.preventDefault();
        setFindOpen(true);
        return;
      }
      if (!findOpen) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setFindOpen(false);
        return;
      }
      if (event.key === "Enter") {
        // Only the find input's Enter steps: the same chord elsewhere on the
        // page (the composer, a dialog button) is not ours to swallow.
        if (event.target !== inputRef.current) return;
        event.preventDefault();
        step(event.shiftKey ? -1 : 1);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [findOpen, hits.length]);

  useEffect(() => {
    if (findOpen) inputRef.current?.focus();
  }, [findOpen]);

  const toggleFile = useCallback((file: number) => {
    setCollapsed((previous) => toggled(previous, file));
  }, []);

  const openFold = useCallback((id: string) => {
    setExpanded((previous) => {
      if (previous === "all") return previous;
      const next = new Set(previous);
      next.add(id);
      return next;
    });
  }, []);

  // Word-level change runs of one side-by-side row, computed once per patch.
  const wordsOf = (key: string, oldText: string, newText: string): [WordSeg[], WordSeg[]] | null => {
    const cached = wordsCache.current.get(key);
    if (cached !== undefined) return cached;
    const words = diffWords(oldText, newText);
    wordsCache.current.set(key, words);
    return words;
  };
  const foldsOpen = expanded === "all" || expanded.size > 0;

  /** One file header row, reused by the pinned copy that covers the list. */
  const fileHead = (file: number, key: string | number, extra = ""): JSX.Element | null => {
    const target = files[file];
    if (target === undefined) return null;
    const stat = stats[file] ?? { add: 0, del: 0 };
    const path = splitPath(target.path);
    const toggle = (): void => toggleFile(file);
    return (
      <div
        class={`gv-row gv-file-head${extra}`}
        key={key}
        role="button"
        tabIndex={0}
        data-tip={target.path}
        onClick={toggle}
        onKeyDown={(event) => {
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          toggle();
        }}
      >
        <span class={`gv-caret${collapsed.has(file) ? " closed" : ""}`}>▾</span>
        <span class="gv-file-path">
          <span class="gv-dir">{path.dir}</span>
          {path.name}
          {target.origPath !== null && target.origPath !== target.path ? (
            <span class="gv-file-from"> ← {target.origPath}</span>
          ) : null}
        </span>
        {stat.add === 0 && stat.del === 0 ? null : (
          <span class="gv-stats">
            {stat.add === 0 ? null : <span class="gv-add-count">+{stat.add}</span>}
            {stat.del === 0 ? null : <span class="gv-del-count">-{stat.del}</span>}
          </span>
        )}
        {target.binary ? <span class="gv-tag">二进制</span> : null}
      </div>
    );
  };

  const rows: JSX.Element[] = [];
  for (let index = virtual.start; index < virtual.end; index += 1) {
    const item = items[index];
    if (item === undefined) break;
    switch (item.kind) {
      case "file": {
        const head = fileHead(item.file, index);
        if (head !== null) rows.push(head);
        break;
      }
      case "binary":
        rows.push(
          <div class="gv-row gv-note" key={index}>
            二进制文件，没有可显示的文本差异。
          </div>,
        );
        break;
      case "hunk": {
        const actions = hunkActions === null ? null : hunkActions(item.hunk);
        rows.push(
          <div class="gv-row gv-hunk" key={index}>
            <span class="gv-hunk-text">{item.header}</span>
            {actions === null ? null : <span class="gv-hunk-actions">{actions}</span>}
          </div>,
        );
        break;
      }
      case "note":
        rows.push(
          <div class="gv-row gv-note" key={index}>
            {item.text}
          </div>,
        );
        break;
      case "fold":
        rows.push(
          <button class="gv-row gv-fold" key={index} onClick={() => openFold(item.id)}>
            展开 {item.count} 行未改动
          </button>,
        );
        break;
      case "line": {
        const line = lineAt(files, item.file, item.hunk, item.row);
        if (line === undefined || line.kind === "note") break;
        const kind = line.kind;
        const marks = marksByRow.get(rowKey(item.file, item.hunk, item.row));
        const html = codeHtml(line.text, langs[item.file], marks, active, null, null);
        rows.push(
          <div class={`gv-row gv-${kind}`} key={index}>
            <span class="gv-gutter">
              <span class="gv-num">{kind === "add" ? "" : line.old}</span>
              <span class="gv-num">{kind === "del" ? "" : line.new}</span>
              <span class="gv-sign">{kind === "add" ? "+" : kind === "del" ? "-" : " "}</span>
            </span>
            <span class="gv-text" dangerouslySetInnerHTML={{ __html: html }} />
          </div>,
        );
        break;
      }
      case "duo": {
        const left = item.del === null ? undefined : lineAt(files, item.file, item.hunk, item.del);
        const right = item.add === null ? undefined : lineAt(files, item.file, item.hunk, item.add);
        // Word-level runs need the removed and the added text of the same row.
        const words =
          left !== undefined && left.kind === "del" && right !== undefined && right.kind === "add"
            ? wordsOf(`${item.file}:${item.hunk}:${item.del}:${item.add}`, left.text, right.text)
            : null;
        const cell = (row: number | null, side: "old" | "new"): JSX.Element => {
          const line = row === null ? undefined : lineAt(files, item.file, item.hunk, row);
          if (row === null || line === undefined || line.kind === "note") return <div class="gv-half gv-blank" />;
          const kind = line.kind;
          const marks = marksByRow.get(rowKey(item.file, item.hunk, row));
          const html = codeHtml(
            line.text,
            langs[item.file],
            marks,
            active,
            words === null ? null : words[side === "old" ? 0 : 1],
            kind === "ctx" ? null : kind,
          );
          const num = kind === "ctx" ? (side === "old" ? line.old : line.new) : kind === "del" ? line.old : line.new;
          return (
            <div class={`gv-half gv-${kind}`} onScroll={syncHalf}>
              <span class="gv-gutter">
                <span class="gv-num">{num}</span>
                <span class="gv-sign">{kind === "add" ? "+" : kind === "del" ? "-" : " "}</span>
              </span>
              <span class="gv-text" dangerouslySetInnerHTML={{ __html: html }} />
            </div>
          );
        };
        rows.push(
          <div class="gv-row gv-duo" key={index}>
            {cell(item.del, "old")}
            {cell(item.add, "new")}
          </div>,
        );
        break;
      }
    }
  }

  return (
    <div class="gv-pane">
      <div class="gv-tools">
        <div class="gv-seg">
          <button
            class={layoutPref === "split" ? "on" : ""}
            data-tip="并排显示，窄于两栏时自动改为统一视图"
            onClick={() => setGitDiffLayout("split")}
          >
            并排
          </button>
          <button class={layoutPref === "unified" ? "on" : ""} data-tip="统一显示" onClick={() => setGitDiffLayout("unified")}>
            统一
          </button>
        </div>
        <button class="gv-tool" onClick={() => setExpanded(foldsOpen ? new Set<string>() : "all")}>
          {foldsOpen ? "折叠未改动" : "展开未改动"}
        </button>
        <button class="gv-tool" data-tip="查找（Ctrl+F）" onClick={() => setFindOpen(true)}>
          查找
        </button>
        <span class="gv-grow" />
        <span class="gv-stats">
          {total.add === 0 ? null : <span class="gv-add-count">+{total.add}</span>}
          {total.del === 0 ? null : <span class="gv-del-count">-{total.del}</span>}
        </span>
      </div>
      {findOpen ? (
        <div class="gv-find">
          <input
            ref={inputRef}
            value={query}
            placeholder="在差异中查找"
            spellcheck={false}
            onInput={(event) => {
              setQuery(event.currentTarget.value);
              setCurrent(0);
            }}
          />
          <button
            class={`gv-find-flag${regex ? " on" : ""}`}
            data-tip="正则表达式"
            onClick={() => {
              setRegex(!regex);
              setCurrent(0);
            }}
          >
            .*
          </button>
          <button
            class={`gv-find-flag${matchCase ? " on" : ""}`}
            data-tip="区分大小写"
            onClick={() => {
              setMatchCase(!matchCase);
              setCurrent(0);
            }}
          >
            Aa
          </button>
          <span
            class="gv-count"
            data-tip={scan.limited ? `命中过多，只列出前 ${HIT_LIMIT} 处，请细化关键词` : undefined}
          >
            {query === ""
              ? ""
              : `${hits.length === 0 ? 0 : active + 1} / ${hits.length}${scan.limited ? "+" : ""}`}
          </span>
          <button
            class="gv-tool"
            data-tip="上一个（Shift+Enter）"
            aria-label="上一个"
            disabled={hits.length === 0}
            onClick={() => step(-1)}
          >
            ↑
          </button>
          <button
            class="gv-tool"
            data-tip="下一个（Enter）"
            aria-label="下一个"
            disabled={hits.length === 0}
            onClick={() => step(1)}
          >
            ↓
          </button>
          <button class="gv-tool" data-tip="关闭（Esc）" aria-label="关闭查找" onClick={() => setFindOpen(false)}>
            ✕
          </button>
        </div>
      ) : null}
      <div class="gv-diff-body">
        <div class="gv-scroll" ref={setScroll} onScroll={onScroll}>
          <div
            class={`gv-lines ${layout}`}
            style={{ height: `${virtual.totalHeight}px`, paddingTop: `${virtual.offset}px` }}
          >
            {rows}
          </div>
        </div>
        {/* The header row is virtualized away once it leaves the list, so a copy
            of it covers the top: the file name stays in view while scrolling. */}
        {pinned === null || !pinned.shown ? null : fileHead(pinned.file, "pinned", " gv-pin-head")}
      </div>
    </div>
  );
}
