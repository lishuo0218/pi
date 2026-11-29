// Edit tool card: collapsed-bar style (类 Claude.ai). Open while the call runs,
// one bar with status, file path and +N −M stats; the layout toggle and the
// preview button exist only while the card is open, so a folded card is just its
// one line. The diff below the bar (per-line syntax highlight, word-level change
// highlight) is replaced seamlessly when the result arrives. The turn's end
// shuts the card and a click pins the choice for the rest of that turn. While the
// tool runs (or while its arguments still stream), the bridge computes a preview
// diff from the call args and the card shows it as-is; when that preview is
// unavailable the card falls back to a diff of the call's own texts, marked as
// an estimate. The preview button opens the same diff in the right column, with
// the file content one click away.
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { JSX } from "preact";
import type { ToolExecution } from "./tool-store";
import { getDiffLayout, onDiffLayoutChange, setDiffLayout, type DiffLayout } from "./diff-layout";
import { tokenHeaders } from "./access-token";
import { getPiCwd, onPiCwdChange } from "./pi-cwd";
import { formatLineDiff } from "./diff-engine";
import { langForPath } from "./highlight";
import { PathLabel, relativeToCwd, splitPath, toolPathArg } from "./path-label";
import { IconChevron, IconColumns, IconEdit, IconEye } from "./icons";
import { Collapse } from "./collapse";
import { openPreview } from "./preview-target";
import { DiffView, diffStats, parseRows } from "./diff-view";
import { buttonA11y } from "./a11y";
import { useFold } from "./turn-fold";

/** One in-flight preview per running edit; survives card remounts. */
const previewCache = new Map<string, Promise<string | undefined>>();

type PreviewRequest = { path: string; edits: { oldText: string; newText: string }[] };

/** Extract the preview request from edit args (wire input; validated). */
function previewRequest(args: Record<string, unknown>): PreviewRequest | null {
  const path = args.path ?? args.file_path ?? args.filePath;
  if (typeof path !== "string" || !path) return null;
  const edits: { oldText: string; newText: string }[] = [];
  if (Array.isArray(args.edits)) {
    for (const entry of args.edits) {
      const edit = entry as { oldText?: unknown; newText?: unknown };
      if (typeof edit?.oldText === "string" && typeof edit?.newText === "string") {
        edits.push({ oldText: edit.oldText, newText: edit.newText });
      }
    }
  } else if (typeof args.oldText === "string" && typeof args.newText === "string") {
    edits.push({ oldText: args.oldText, newText: args.newText });
  }
  if (edits.length === 0) return null;
  return { path, edits };
}

function fetchPreview(request: PreviewRequest): Promise<string | undefined> {
  return fetch("/api/edit-preview", {
    method: "POST",
    headers: { "content-type": "application/json", ...tokenHeaders() },
    body: JSON.stringify(request),
  })
    .then((res) => (res.ok ? (res.json() as Promise<{ diff?: string }>) : Promise.resolve(null)))
    .then((data) => (data !== null && typeof data.diff === "string" ? data.diff : undefined))
    .catch(() => undefined);
}

function getPreview(toolCallId: string, request: PreviewRequest): Promise<string | undefined> {
  let promise = previewCache.get(toolCallId);
  if (!promise) {
    promise = fetchPreview(request);
    previewCache.set(toolCallId, promise);
    while (previewCache.size > 50) {
      const first = previewCache.keys().next().value;
      if (first === undefined) break;
      previewCache.delete(first);
    }
  }
  return promise;
}

/**
 * Diff of the call's own texts, for when the file preview cannot be read (the
 * bridge may be older than the endpoint). Line numbers are relative to the
 * fragments, so the card marks these stats as an estimate.
 */
function argsDiff(request: PreviewRequest): string {
  const oldText = request.edits.map((edit) => edit.oldText).join("\n");
  const newText = request.edits.map((edit) => edit.newText).join("\n");
  return formatLineDiff(oldText, newText, 2);
}

export function EditCard({ exec }: { exec: ToolExecution }): JSX.Element {
  const running = exec.state === "running";
  const isError = exec.isError;
  // Open while the call runs; the turn's end shuts it (see turn-fold.ts).
  const { open, toggle: toggleFold } = useFold(running, exec.toolCallId);
  const [layout, setLayoutState] = useState<DiffLayout>(getDiffLayout);
  useEffect(() => onDiffLayoutChange(() => setLayoutState(getDiffLayout())), []);

  const [preview, setPreview] = useState<string | undefined>(undefined);
  const [estimated, setEstimated] = useState(false);
  // Complete args only: an edit preview needs the path and every old/new text.
  const request = useMemo(() => previewRequest(exec.args), [exec.args]);
  useEffect(() => {
    if (!running || exec.diff !== undefined || request === null) return;
    // Same toolCallId may remount (message re-render); the cache reuses the fetch.
    void getPreview(exec.toolCallId, request).then((diff) => {
      if (diff !== undefined) {
        setPreview(diff);
        setEstimated(false);
        return;
      }
      setPreview(argsDiff(request));
      setEstimated(true);
    });
  }, [running, exec.diff, request, exec.toolCallId]);

  const diff = exec.diff ?? (running ? preview : undefined);
  const rows = useMemo(() => (diff === undefined ? [] : parseRows(diff)), [diff]);
  const stats = useMemo(() => diffStats(rows), [rows]);
  const [cwd, setCwdState] = useState<string | null>(getPiCwd);
  useEffect(() => onPiCwdChange(() => setCwdState(getPiCwd())), []);
  const meta = useMemo(() => {
    const raw = toolPathArg(exec.args) ?? "";
    const display = relativeToCwd(raw, cwd) ?? raw;
    return { lang: langForPath(raw), raw, ...splitPath(display) };
  }, [exec.args, cwd]);

  const diffRef = useRef<HTMLDivElement | null>(null);
  const scrolled = useRef(false); // first-change scroll already done for this opening
  const scrollToFirstChange = (): void => {
    const container = diffRef.current;
    if (!container) return;
    const target = container.querySelector(".diff-line.add, .diff-line.del");
    if (!target) return;
    const rect = target.getBoundingClientRect();
    const crect = container.getBoundingClientRect();
    container.scrollTop += rect.top - crect.top - 8;
  };
  const toggle = (): void => {
    // Opening a shut card scrolls its first change into view once.
    scrolled.current = open;
    toggleFold();
  };
  // A card opened by the user scrolls its first change into view once.
  useEffect(() => {
    if (!open || scrolled.current || !diffRef.current) return;
    scrolled.current = true;
    requestAnimationFrame(scrollToFirstChange);
  });

  const toggleLayout = (e: JSX.TargetedEvent<HTMLButtonElement>): void => {
    e.stopPropagation();
    setDiffLayout(layout === "split" ? "unified" : "split");
  };

  return (
    <div class={`edit-card ${running ? "running" : isError ? "error" : "done"}${open ? " open" : ""}`}>
      <div class="edit-bar sum" onClick={toggle} {...buttonA11y(toggle)} aria-expanded={open}>
        <span class="caret">
          <IconChevron />
        </span>
        {running ? <span class="spinner" /> : null}
        <IconEdit size={13} />
        {meta.raw ? <PathLabel dir={meta.dir} name={meta.name} tip={meta.raw} /> : (
          <span class="file-path">
            <span class="file-name">{exec.toolName || "edit"}</span>
          </span>
        )}
        {stats.added + stats.removed > 0 ? (
          <span class="edit-stats">
            <span class="stat-add">+{stats.added}</span>
            <span class="stat-del">−{stats.removed}</span>
          </span>
        ) : null}
        {running && estimated ? (
          <span class="edit-pending" data-tip="文件预览不可用，按调用参数估算">
            预计
          </span>
        ) : null}
        {running && diff === undefined && request !== null ? <span class="edit-pending">预览计算中…</span> : null}
        {exec.durationMs != null && !running ? (
          <span class="tool-duration">{(exec.durationMs / 1000).toFixed(1)}s</span>
        ) : null}
        {meta.raw && open ? (
          <button
            class="edit-layout"
            data-tip={diff === undefined ? "预览该文件" : "预览这次改动"}
            onClick={(e) => {
              e.stopPropagation();
              // The preview shows what the card shows: an estimate while the
              // call still runs, pi's own diff once it returned.
              openPreview(
                meta.raw,
                diff === undefined
                  ? undefined
                  : { text: diff, label: estimated ? "本次改动（按调用参数估算）" : "本次改动" },
              );
            }}
          >
            <IconEye size={12} />
            预览
          </button>
        ) : null}
        {diff !== undefined && open ? (
          <button
            class="edit-layout"
            data-tip={layout === "split" ? "切换为单栏对比" : "切换为双栏对比"}
            onClick={toggleLayout}
          >
            <IconColumns size={12} />
            {layout === "split" ? "双栏" : "单栏"}
          </button>
        ) : null}
      </div>
      {isError && exec.resultText ? <div class="edit-error">{exec.resultText}</div> : null}
      <Collapse open={open && diff !== undefined}>
        {diff === undefined ? null : (
          <DiffView
            rows={rows}
            lang={meta.lang}
            layout={layout}
            scrollRef={(el) => (diffRef.current = el)}
          />
        )}
      </Collapse>
    </div>
  );
}
