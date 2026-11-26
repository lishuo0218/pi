// Diff rendering shared by the edit cards and the file preview: pi's display
// diff is parsed into rows, paired so a changed line has a counterpart for word
// highlight, then drawn unified (`+N text`) or split (old | new) with per-line
// syntax highlight.
import { useMemo } from "preact/hooks";
import type { JSX } from "preact";
import { diffWords, type WordSeg } from "./diff-engine";
import { lineHtml } from "./highlight";
import type { DiffLayout } from "./diff-layout";

export type DiffRow =
  | { kind: "skip" }
  | { kind: "ctx"; num: string; text: string }
  | { kind: "del"; num: string; text: string }
  | { kind: "add"; num: string; text: string };

type CtxRow = Extract<DiffRow, { kind: "ctx" }>;
type DelRow = Extract<DiffRow, { kind: "del" }>;
type AddRow = Extract<DiffRow, { kind: "add" }>;

export type DiffGroup =
  | { kind: "skip" }
  | { kind: "ctx"; row: CtxRow }
  | { kind: "pair"; del: DelRow; add: AddRow }
  | { kind: "del"; row: DelRow }
  | { kind: "add"; row: AddRow };

/** Parse pi's display diff (sign + padded line number + content) into rows. */
export function parseRows(diff: string): DiffRow[] {
  const rows: DiffRow[] = [];
  for (const line of diff.split("\n")) {
    if (line === "") continue; // trailing-newline artifact
    if (/^ *\.\.\. *$/.test(line)) {
      rows.push({ kind: "skip" });
      continue;
    }
    const sign = line[0] ?? " ";
    const rest = line.slice(1);
    const match = /^ *(\d+) (.*)$/.exec(rest);
    const num = match ? match[1]! : "";
    const text = match ? match[2]! : rest;
    const kind = sign === "+" ? "add" : sign === "-" ? "del" : "ctx";
    rows.push({ kind, num, text });
  }
  return rows;
}

/**
 * Pair consecutive del/add runs index by index so word highlight has a
 * counterpart; surplus rows stay single. Skip rows surface as-is.
 */
export function pairRows(rows: DiffRow[]): DiffGroup[] {
  const groups: DiffGroup[] = [];
  let dels: DelRow[] = [];
  let adds: AddRow[] = [];
  const flush = (): void => {
    const pairs = Math.min(dels.length, adds.length);
    for (let i = 0; i < pairs; i++) groups.push({ kind: "pair", del: dels[i]!, add: adds[i]! });
    for (let i = pairs; i < dels.length; i++) groups.push({ kind: "del", row: dels[i]! });
    for (let i = pairs; i < adds.length; i++) groups.push({ kind: "add", row: adds[i]! });
    dels = [];
    adds = [];
  };
  for (const row of rows) {
    if (row.kind === "del") {
      if (adds.length > 0) flush();
      dels.push(row);
    } else if (row.kind === "add") {
      adds.push(row);
    } else if (row.kind === "skip") {
      flush();
      groups.push({ kind: "skip" });
    } else {
      flush();
      groups.push({ kind: "ctx", row });
    }
  }
  flush();
  return groups;
}

/** Added and removed line counts of parsed rows. */
export function diffStats(rows: DiffRow[]): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const row of rows) {
    if (row.kind === "add") added++;
    else if (row.kind === "del") removed++;
  }
  return { added, removed };
}

/** Word-level segments per changed row pair; a huge line pair is skipped. */
function wordSegsOf(groups: DiffGroup[]): Map<DiffRow, [WordSeg[], WordSeg[]] | null> {
  const map = new Map<DiffRow, [WordSeg[], WordSeg[]] | null>();
  for (const group of groups) {
    if (group.kind === "pair") map.set(group.del, diffWords(group.del.text, group.add.text));
  }
  return map;
}

function DiffLine({ kind, num, html }: { kind: "ctx" | "del" | "add"; num: string; html: string }): JSX.Element {
  return (
    <div class={`diff-line ${kind}`}>
      <span class="diff-num">{num}</span>
      <span class="diff-code" dangerouslySetInnerHTML={{ __html: html }} />
    </div>
  );
}

function UnifiedView({
  groups,
  lang,
  wordSegs,
  scrollRef,
}: {
  groups: DiffGroup[];
  lang: string | undefined;
  wordSegs: Map<DiffRow, [WordSeg[], WordSeg[]] | null>;
  scrollRef: ((el: HTMLDivElement | null) => void) | undefined;
}): JSX.Element {
  return (
    <div class="edit-diff" ref={scrollRef}>
      {groups.map((group, i) => {
        if (group.kind === "skip") return <div key={i} class="diff-skip">⋯</div>;
        if (group.kind === "ctx") {
          return <DiffLine key={i} kind="ctx" num={group.row.num} html={lineHtml(group.row.text, lang, null, null)} />;
        }
        if (group.kind === "del") {
          return <DiffLine key={`${i}d`} kind="del" num={group.row.num} html={lineHtml(group.row.text, lang, null, null)} />;
        }
        if (group.kind === "add") {
          return <DiffLine key={`${i}a`} kind="add" num={group.row.num} html={lineHtml(group.row.text, lang, null, null)} />;
        }
        const segs = wordSegs.get(group.del) ?? null;
        return [
          <DiffLine key={`${i}d`} kind="del" num={group.del.num} html={lineHtml(group.del.text, lang, segs?.[0] ?? null, "del")} />,
          <DiffLine key={`${i}a`} kind="add" num={group.add.num} html={lineHtml(group.add.text, lang, segs?.[1] ?? null, "add")} />,
        ];
      })}
    </div>
  );
}

/** Horizontal scroll of one side follows the other (kept within its max). */
function syncScroll(e: JSX.TargetedEvent<HTMLDivElement>): void {
  const cell = e.currentTarget as HTMLDivElement;
  const row = cell.parentElement;
  if (!row) return;
  const partner = [...row.querySelectorAll<HTMLDivElement>(".edit-cell")].find((c) => c !== cell);
  if (partner) partner.scrollLeft = Math.min(cell.scrollLeft, partner.scrollWidth - partner.clientWidth);
}

function SplitView({
  groups,
  lang,
  wordSegs,
  scrollRef,
}: {
  groups: DiffGroup[];
  lang: string | undefined;
  wordSegs: Map<DiffRow, [WordSeg[], WordSeg[]] | null>;
  scrollRef: ((el: HTMLDivElement | null) => void) | undefined;
}): JSX.Element {
  // The display diff numbers context rows on the old side only; the right
  // cell needs the new-side number = old number + net lines added so far.
  // A skip hides equal numbers of old and new lines, so it leaves shift alone.
  const rowsRendered: JSX.Element[] = [];
  let shift = 0;
  for (let i = 0; i < groups.length; i++) {
    const group = groups[i]!;
    if (group.kind === "skip") {
      rowsRendered.push(<div key={i} class="diff-skip">⋯</div>);
      continue;
    }
    if (group.kind === "ctx") {
      const html = lineHtml(group.row.text, lang, null, null);
      rowsRendered.push(
        <div key={i} class="edit-split-row">
          <div class="edit-cell" onScroll={syncScroll}>
            <DiffLine kind="ctx" num={group.row.num} html={html} />
          </div>
          <div class="edit-cell" onScroll={syncScroll}>
            <DiffLine kind="ctx" num={String(Number(group.row.num) + shift)} html={html} />
          </div>
        </div>,
      );
      continue;
    }
    if (group.kind === "del") {
      const html = lineHtml(group.row.text, lang, null, null);
      rowsRendered.push(
        <div key={i} class="edit-split-row">
          <div class="edit-cell" onScroll={syncScroll}>
            <DiffLine kind="del" num={group.row.num} html={html} />
          </div>
          <div class="edit-cell empty" />
        </div>,
      );
      shift--;
      continue;
    }
    if (group.kind === "add") {
      const html = lineHtml(group.row.text, lang, null, null);
      rowsRendered.push(
        <div key={i} class="edit-split-row">
          <div class="edit-cell empty" />
          <div class="edit-cell" onScroll={syncScroll}>
            <DiffLine kind="add" num={group.row.num} html={html} />
          </div>
        </div>,
      );
      shift++;
      continue;
    }
    const segs = wordSegs.get(group.del) ?? null;
    rowsRendered.push(
      <div key={i} class="edit-split-row">
        <div class="edit-cell" onScroll={syncScroll}>
          <DiffLine kind="del" num={group.del.num} html={lineHtml(group.del.text, lang, segs?.[0] ?? null, "del")} />
        </div>
        <div class="edit-cell" onScroll={syncScroll}>
          <DiffLine kind="add" num={group.add.num} html={lineHtml(group.add.text, lang, segs?.[1] ?? null, "add")} />
        </div>
      </div>,
    );
  }
  return (
    <div class="edit-diff split" ref={scrollRef}>
      {rowsRendered}
    </div>
  );
}

/**
 * Parsed diff rows, drawn in the user's preferred layout. Rows come from the
 * caller so a card that also counts them parses once. `scrollRef` hands the
 * scroll container to callers that need to scroll to the first change.
 */
export function DiffView({
  rows,
  lang,
  layout,
  scrollRef,
}: {
  rows: DiffRow[];
  /** Language of the changed file, for syntax highlight. */
  lang: string | undefined;
  layout: DiffLayout;
  scrollRef?: (el: HTMLDivElement | null) => void;
}): JSX.Element {
  const groups = useMemo(() => pairRows(rows), [rows]);
  const wordSegs = useMemo(() => wordSegsOf(groups), [groups]);
  return layout === "split" ? (
    <SplitView groups={groups} lang={lang} wordSegs={wordSegs} scrollRef={scrollRef} />
  ) : (
    <UnifiedView groups={groups} lang={lang} wordSegs={wordSegs} scrollRef={scrollRef} />
  );
}