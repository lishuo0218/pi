// The transcript: rows of the session (messages, tool cards, collapsed activity
// groups, per-turn file cards), virtualised to the tail slice, auto-scrolled to
// the bottom while the user is there.
import { Fragment, type JSX } from "preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { useSyncExternalStore } from "preact/compat";
import type { UserMessage } from "./protocol";
import type { StreamRow } from "./session-store";
import { store, tools } from "./stores";
import { applyEarlier } from "./session-snapshot";
import { ActivityGroup } from "./activity-group";
import { groupActivities, type DisplayUnit } from "./activity-groups";
import { duplicateBashRows, renderedRows } from "./stream-rows";
import { MessageView, textOf } from "./messages";
import { sessionFiles, type SessionTurn } from "./session-files";
import { Logo } from "./logo";
import { TurnFilesCard } from "./turn-files-card";
import { getPiCwd } from "./pi-cwd";
import { endTurn } from "./turn-fold";
import type { Theme } from "./theme";

/** Rows mounted at first; "load earlier" grows the slice by 100. */
const FIRST_SLICE = 50;
/** New rows per "load earlier" click while rows are still hidden. */
const SLICE_STEP = 100;
/** Distance from the bottom that still counts as "following" the stream. */
const BOTTOM_SLACK = 40;

/** What the stream draws, derived from the stores once per store change. */
type Derived = {
  units: DisplayUnit[];
  /** Units that close a turn, so they carry the time/token footer. */
  turnEndUnits: ReadonlySet<string>;
  /** For each user row, which occurrence of its text it is. */
  forkOccurrence: ReadonlyMap<string, number>;
  /** The turn's file card, keyed by the unit it is drawn after. */
  cardAfterUnit: ReadonlyMap<string, SessionTurn>;
  /** Turns no user row can place; drawn above the transcript. */
  orphanTurns: SessionTurn[];
};

function deriveTranscript(running: boolean): Derived {
  // Only rows that draw something may take a slice slot: a hydrated session
  // has one toolResult row per tool call (rendered as the tool card, not as a
  // row) plus a system message per tool-set change (never rendered). Counting
  // them made "还有 N 条" mostly phantom and could slice a turn in half.
  const visible = renderedRows(store.rows, tools.executions);
  // A bash tool execution is already rendered as a ToolCard in the assistant
  // message; pi also writes a bashExecution transcript row for the same run,
  // so command and output would show twice. Pair them by command text (see
  // duplicateBashRows); a panel-run bash has no execution and stays visible.
  const hiddenBashRows = duplicateBashRows(visible, [...tools.executions.values()]);
  const rows = hiddenBashRows.size === 0 ? visible : visible.filter((row) => !hiddenBashRows.has(row.id));
  // Rows are not what the stream draws: a run of thinking + bash collapses into
  // one summarised unit, and its member rows disappear (see activity-groups).
  const units = groupActivities(rows, running);
  // The last assistant unit of each turn (just before the next user message, or
  // the end of the stream) carries the time / token footer. A turn's assistant
  // rows are interleaved with toolResult rows, so only a user row closes it.
  const turnEndUnits = new Set<string>();
  let lastAssistantUnit: string | null = null;
  for (const unit of units) {
    const role = unit.kind === "row" ? unit.row.message.role : "assistant";
    if (role === "user") {
      if (lastAssistantUnit) turnEndUnits.add(lastAssistantUnit);
      lastAssistantUnit = null;
    } else if (role === "assistant") {
      lastAssistantUnit = unit.id;
    }
  }
  if (lastAssistantUnit) turnEndUnits.add(lastAssistantUnit);
  // For each user row, which occurrence of its (possibly repeated) text it is;
  // lets fork target the exact message instead of the last textual match.
  const forkOccurrence = new Map<string, number>();
  const textCount = new Map<string, number>();
  for (const unit of units) {
    if (unit.kind !== "row" || unit.row.kind !== "message" || unit.row.message.role !== "user") continue;
    const text = textOf((unit.row.message as UserMessage).content);
    const n = textCount.get(text) ?? 0;
    textCount.set(text, n + 1);
    forkOccurrence.set(unit.id, n);
  }
  // One file card per turn, after that turn's last row: the current turn's card
  // therefore lands at the bottom of the stream, right above the composer. A
  // turn ends where the next row is a user message, or at the end of the rows.
  const fileTurns = sessionFiles(tools).turns;
  const fileTurnByIndex = new Map(fileTurns.map((turn) => [turn.index, turn]));
  const cardAfterUnit = new Map<string, SessionTurn>();
  let turnIndex = 0;
  for (let i = 0; i < units.length; i++) {
    const unit = units[i]!;
    const isUser = isUserUnit(unit);
    if (isUser) turnIndex += 1;
    const next = units[i + 1];
    const endsTurn = next === undefined || isUserUnit(next);
    if (!endsTurn) continue;
    const turn = fileTurnByIndex.get(turnIndex);
    if (turn !== undefined) cardAfterUnit.set(unit.id, turn);
  }
  // Turns the user rows cannot place (calls made before any user message) go to
  // the top of the stream instead of being dropped.
  const placed = new Set([...cardAfterUnit.values()].map((turn) => turn.index));
  return {
    units,
    turnEndUnits,
    forkOccurrence,
    cardAfterUnit,
    orphanTurns: fileTurns.filter((turn) => !placed.has(turn.index)),
  };
}

function isUserUnit(unit: DisplayUnit): boolean {
  return unit.kind === "row" && unit.row.message.role === "user";
}

export function MessageStream({
  running,
  theme,
  onFork,
}: {
  running: boolean;
  theme: Theme;
  onFork: (text: string, occurrence: number) => void;
}): JSX.Element {
  const version = useSyncExternalStore(
    (cb) => store.subscribe(cb),
    () => store.version,
  );
  const toolVersion = useSyncExternalStore(
    (cb) => tools.subscribe(cb),
    () => tools.version,
  );
  const scrollRef = useRef<HTMLDivElement | null>(null);
  // The turn is over: every fold in the transcript shuts (turn-fold.ts).
  const wasRunning = useRef(running);
  useEffect(() => {
    if (wasRunning.current && !running) endTurn();
    wasRunning.current = running;
  }, [running]);
  const [follow, setFollow] = useState(true);
  // 分区懒渲染 (PRD 性能): only the tail slice is mounted; "加载更早" grows it.
  const [visibleCount, setVisibleCount] = useState(FIRST_SLICE);
  // Open file-card disclosures, keyed by turn index. The open flag cannot live
  // in the card: the running turn's card moves to a new host unit on every
  // streamed row, which remounts it and would collapse it under the user.
  const [openFileTurns, setOpenFileTurns] = useState<Set<number>>(new Set());
  const toggleFileTurn = (index: number): void => {
    setOpenFileTurns((prev) => {
      const next = new Set(prev);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  };
  // Every token re-renders the stream; the transcript itself is rebuilt only
  // when the stores changed, not on a theme or follow-flag change.
  const derived = useMemo(() => deriveTranscript(running), [version, toolVersion, running]);
  const hiddenCount = Math.max(0, derived.units.length - visibleCount);
  const visibleUnits = derived.units.slice(-visibleCount);
  const cwd = getPiCwd();

  // Autoscroll (F-18): follow while user is at bottom; pause on manual scroll up.
  // Only new content can move the bottom, so this runs on store changes rather
  // than after every render the composer causes.
  useEffect(() => {
    const el = scrollRef.current;
    if (el && follow) el.scrollTop = el.scrollHeight;
  }, [follow, version, toolVersion, visibleCount]);

  // Scroll events arrive faster than frames; coalescing them into one layout
  // read per frame keeps a fast scroll from re-rendering the transcript.
  const scrollFrame = useRef(0);
  useEffect(() => () => cancelAnimationFrame(scrollFrame.current), []);

  const onScroll = (): void => {
    if (scrollFrame.current !== 0) return;
    scrollFrame.current = requestAnimationFrame(() => {
      scrollFrame.current = 0;
      const el = scrollRef.current;
      if (!el) return;
      const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < BOTTOM_SLACK;
      setFollow((prev) => (prev === atBottom ? prev : atBottom));
    });
  };

  const scrollToBottom = (): void => {
    const el = scrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
      setFollow(true);
    }
  };

  const loadEarlier = (): void => {
    const el = scrollRef.current;
    const prevHeight = el?.scrollHeight ?? 0;
    const prevTop = el?.scrollTop ?? 0;
    if (hiddenCount > 0) {
      setVisibleCount((c) => c + Math.min(SLICE_STEP, hiddenCount));
    } else {
      // Nothing older is hidden in the transcript, so the rest of the history is
      // behind the last compaction, which only get_entries still has.
      const earlier = store.takeEarlier();
      if (earlier.length === 0) return;
      applyEarlier(earlier);
      // Reveal the prepended rows in this click instead of one click later.
      setVisibleCount((c) => c + earlier.length);
    }
    // Keep the viewport anchored to the same content after prepending rows:
    // shift by exactly the height that was added above the old position.
    requestAnimationFrame(() => {
      const el2 = scrollRef.current;
      if (el2) el2.scrollTop = prevTop + (el2.scrollHeight - prevHeight);
    });
  };

  // "Load earlier" is worth showing while anything is hidden: rows beyond the
  // slice, or pre-compaction messages get_entries still holds.
  const earlierLabel =
    hiddenCount > 0
      ? `加载更早消息（还有 ${hiddenCount} 条）`
      : store.hasEarlier()
        ? "加载压缩前的历史消息"
        : null;

  return (
    <main class="stream-scroll" ref={scrollRef} onScroll={onScroll} aria-label="对话">
      <div class="stream">
        {earlierLabel === null ? null : (
          <button class="load-earlier" onClick={loadEarlier}>
            {earlierLabel}
          </button>
        )}
        {derived.orphanTurns.map((turn) => (
          <div class="narrow" key={`files-${turn.index}`}>
            <TurnFilesCard
              turn={turn}
              cwd={cwd}
              theme={theme}
              open={openFileTurns.has(turn.index)}
              onToggle={() => toggleFileTurn(turn.index)}
            />
          </div>
        ))}
        {derived.units.length === 0 ? (
          <div class="empty-state">
            <Logo size={40} />
            <div class="es-title">{store.state.sessionName ?? "Pi"}</div>
            <div class="es-hint">输入内容开始对话，/ 唤起命令</div>
          </div>
        ) : (
          visibleUnits.map((unit) => {
            const turn = derived.cardAfterUnit.get(unit.id);
            return (
              <Fragment key={unit.id}>
                {unit.kind === "group" ? (
                  <ActivityGroup
                    unit={unit}
                    toolStore={tools}
                    atTurnEnd={derived.turnEndUnits.has(unit.id)}
                  />
                ) : (
                  <RowView
                    row={unit.row}
                    theme={theme}
                    hidden={unit.hidden}
                    end={unit.end}
                    onFork={onFork}
                    forkOccurrence={derived.forkOccurrence.get(unit.id) ?? 0}
                    atTurnEnd={derived.turnEndUnits.has(unit.id)}
                  />
                )}
                {turn === undefined ? null : (
                  <div class="narrow">
                    <TurnFilesCard
                      turn={turn}
                      cwd={cwd}
                      theme={theme}
                      open={openFileTurns.has(turn.index)}
                      onToggle={() => toggleFileTurn(turn.index)}
                    />
                  </div>
                )}
              </Fragment>
            );
          })
        )}
      </div>
      {follow ? null : (
        <button class="back-bottom" onClick={scrollToBottom}>
          回到底部
        </button>
      )}
    </main>
  );
}

function RowView({
  row,
  theme,
  hidden,
  end,
  onFork,
  forkOccurrence,
  atTurnEnd,
}: {
  row: StreamRow;
  theme: Theme;
  /** Content a folding group above took over; not drawn here. */
  hidden: number[];
  /** This unit holds the message's end: footer, running line, error. */
  end: boolean;
  onFork: (text: string, occurrence: number) => void;
  forkOccurrence: number;
  atTurnEnd: boolean;
}): JSX.Element {
  return (
    <MessageView
      message={row.message}
      toolStore={tools}
      theme={theme}
      hidden={hidden}
      end={end}
      onFork={onFork}
      forkOccurrence={forkOccurrence}
      atTurnEnd={atTurnEnd}
    />
  );
}