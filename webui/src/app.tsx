// Root app (M3): M1/M2 features plus session panel (F-20/F-21), fork (F-21),
// slash command autocomplete (F-22), extension UI mapping (F-23), bash panel
// (F-24), Git drawer, compaction + context usage (F-25), retry banner (F-26),
// full-screen Git view (F-29). The shell owns the connection, every command and
// the page layout; the top bar, transcript, composer and notices draw their own
// part of it.
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { useSyncExternalStore } from "preact/compat";
import type { JSX } from "preact";
import type { ConnState } from "./rpc-connection";
import { bindRecords, type Disposition, type RetryInfo, type RunPhase } from "./record-binder";
import { store, todo, tools, conn } from "./stores";
import { applyMessages } from "./session-snapshot";
import { ExtensionDialog, StatusChips, WidgetArea } from "./extension-ui";
import { Sidebar } from "./sidebar";
import { RightPanel } from "./right-panel";
import { tokenQuery } from "./access-token";
import { getPreviewWidth, onPreviewWidthChange } from "./panel-width";
import { getSidebarWidth, onSidebarWidthChange } from "./sidebar-width";
import { getStreamWidth, onStreamWidthChange } from "./stream-width";
import { closePreview, getPreviewRequest, onPreviewChange } from "./preview-target";
import { GitView } from "./git/git-view";
import { TooltipLayer } from "./tooltip";
import { droppedMessages } from "./session-history";
import { ModelDeleteDialog, ModelEditor } from "./model-editor";
import { getPiCwd } from "./pi-cwd";
import { setPiCwd as reportPiCwd } from "./pi-cwd";
import { initTheme, toggleTheme, watchSystemTheme, type Theme } from "./theme";
import { DEFAULT_KEYBINDINGS, matchesKey } from "./keybindings";
import { Topbar, type ContextUsage } from "./topbar";
import { MessageStream } from "./message-stream";
import { Composer, type DeliveryMode } from "./composer";
import { ProblemBanner, QueueBar, RetryBanner } from "./banners";
import type {
  AgentMessage,
  CommandInfo,
  ExtensionUiDialog,
  ExtensionUiResponse,
  Model,
  ModelDraft,
  ModelEntry,
  ModelsConfigSnapshot,
  SessionEntryRecord,
} from "./protocol";

type ThinkingLevels = { levels: string[] } | null;
type SessionTotals = { input: number; output: number; cost: number } | null;

/** A dialog belongs to the session attached when it arrived (see respondUi). */
type QueuedDialog = ExtensionUiDialog & { sessionFile: string | null };

function wsUrl(): string {
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  // A browser cannot set a header on the upgrade request, so the WebSocket is
  // the one endpoint that carries the token in its query.
  return `${proto}//${location.host}/ws${tokenQuery()}`;
}

export function App(): JSX.Element {
  const version = useSyncExternalStore(
    (cb) => store.subscribe(cb),
    () => store.version,
  );
  const toolVersion = useSyncExternalStore(
    (cb) => tools.subscribe(cb),
    () => tools.version,
  );
  const [connState, setConnState] = useState<ConnState>("connecting");
  const [runPhase, setRunPhase] = useState<RunPhase>("idle");
  const [models, setModels] = useState<Model[]>([]);
  // Models the user added in models.json (bridge snapshot), for the picker's
  // edit/delete rows; null until the bridge answered.
  const [customModels, setCustomModels] = useState<ModelsConfigSnapshot | null>(null);
  /** Open add/edit form; null keeps it closed. */
  const [modelEditor, setModelEditor] = useState<{ entry: ModelEntry | null } | null>(null);
  const [modelToDelete, setModelToDelete] = useState<ModelEntry | null>(null);
  const [thinkingLevels, setThinkingLevels] = useState<ThinkingLevels>(null);
  const [commands, setCommands] = useState<CommandInfo[]>([]);
  const [toasts, setToasts] = useState<{ id: number; text: string; err: boolean }[]>([]);
  // pi can hold several dialogs pending at once (each extension_ui_request
  // has its own id on the agent side), so they queue FIFO: answering the
  // front one reveals the next instead of dropping earlier requests.
  const [dialogQueue, setDialogQueue] = useState<QueuedDialog[]>([]);
  const dialog = dialogQueue[0] ?? null;
  const [statuses, setStatuses] = useState(new Map<string, string>());
  const [widgets, setWidgets] = useState(new Map<string, { lines: string[]; placement: string }>());
  const [retry, setRetry] = useState<RetryInfo | null>(null);
  const [contextUsage, setContextUsage] = useState<ContextUsage>(null);
  const [sessionTotals, setSessionTotals] = useState<SessionTotals>(null);
  const [showGit, setShowGit] = useState(false);
  const [todoOpen, setTodoOpen] = useState(true);
  // The panel's file preview is opened from leaf components (file tree, tool
  // cards) through preview-target.ts, so the root only subscribes to it.
  const [preview, setPreview] = useState(getPreviewRequest);
  useEffect(() => onPreviewChange(() => setPreview(getPreviewRequest())), []);
  const [previewWidth, setPreviewWidth] = useState(getPreviewWidth);
  useEffect(() => onPreviewWidthChange(() => setPreviewWidth(getPreviewWidth())), []);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [sidebarWidth, setSidebarWidth] = useState(getSidebarWidth);
  useEffect(() => onSidebarWidthChange(() => setSidebarWidth(getSidebarWidth())), []);
  const [streamWidth, setStreamWidth] = useState(getStreamWidth);
  useEffect(() => onStreamWidthChange(() => setStreamWidth(getStreamWidth())), []);
  const [injected, setInjected] = useState<{ v: number; text: string } | null>(null);
  const [readOnly, setReadOnly] = useState(false);
  const [piExited, setPiExited] = useState<{ code: number | null; signal: string | null } | null>(null);
  const [piCwd, setPiCwd] = useState<string | null>(null);
  const [piError, setPiError] = useState<string | null>(null);
  const [compacting, setCompacting] = useState(false);
  const [theme, setTheme] = useState<Theme>(initTheme);
  const injectSeq = useRef(0);
  const toastSeq = useRef(0);
  /** Bumped by every record that finalizes streamed content (see rehydrate). */
  const streamEndSeq = useRef(0);
  /** Generation of the running rehydrate; older snapshots are discarded. */
  const rehydrateSeq = useRef(0);
  // Read by the mount effect and the key handler, which are registered before
  // the state they read can be seen: the ref is the value at call time.
  const connStateRef = useRef<ConnState>("connecting");
  connStateRef.current = connState;
  const piExitedRef = useRef(false);
  piExitedRef.current = piExited !== null;
  const runningRef = useRef(false);
  runningRef.current = runPhase !== "idle";
  const readOnlyRef = useRef(false);
  readOnlyRef.current = readOnly;

  // The stream/composer/banners shift left by this var when the sidebar shows.
  useLayoutEffect(() => {
    document.documentElement.style.setProperty("--sidebar-w", sidebarOpen ? `${sidebarWidth}px` : "0px");
  }, [sidebarOpen, sidebarWidth]);

  // The Git panel is a column, not an overlay: the stream gives up its width so
  // the conversation stays readable beside the commit box, files and history.
  useLayoutEffect(() => {
    document.documentElement.style.setProperty("--git-w", showGit ? "380px" : "0px");
  }, [showGit]);

  // The right panel occupies a strip on the right edge: the ToDo and file tree
  // view at a fixed width, a file preview at its dragged width.
  const panelOpen = todoOpen || preview !== null;
  useLayoutEffect(() => {
    const width = preview === null ? 300 : previewWidth;
    document.documentElement.style.setProperty("--todo-w", panelOpen ? `${width}px` : "0px");
  }, [panelOpen, preview, previewWidth]);

  // The stream column's own cap, on top of the panels' widths: the stylesheet
  // takes 94% of what they leave, so this is the last width in the chain.
  useLayoutEffect(() => {
    document.documentElement.style.setProperty("--stream-max", `${streamWidth}px`);
  }, [streamWidth]);

  const pushToast = (text: string, err = false): void => {
    const id = ++toastSeq.current;
    setToasts((ts) => [...ts, { id, text, err }]);
    if (!err) setTimeout(() => setToasts((ts) => ts.filter((t) => t.id !== id)), 2500);
  };

  const refreshStats = async (): Promise<void> => {
    const res = await conn.command({ type: "get_session_stats" });
    if (res.success) {
      const data = res.data as {
        tokens?: { input?: number; output?: number };
        cost?: number;
        contextUsage?: ContextUsage;
      };
      setContextUsage(data.contextUsage ?? null);
      // Full-session totals per F-17: includes tool nested usage and
      // compaction/summary generation, matching the TUI footer.
      if (data.tokens) {
        setSessionTotals({
          input: data.tokens.input ?? 0,
          output: data.tokens.output ?? 0,
          cost: data.cost ?? 0,
        });
      }
    }
  };

  /** Models the user added in models.json, for the picker's edit/delete rows. */
  const loadModelsConfig = async (): Promise<void> => {
    const res = await conn.command({ type: "bridge_models_config" });
    if (res.success) setCustomModels(res.data as ModelsConfigSnapshot);
  };

  /**
   * Pi reads models.json only at startup, so a saved model shows up after the
   * bridge restarts it. Commands fail while the new process boots; retry
   * instead of reporting "not running" during that window.
   */
  const reloadModels = async (): Promise<boolean> => {
    for (let attempt = 0; attempt < 60; attempt++) {
      const res = await conn.command({ type: "get_available_models" });
      if (res.success) {
        setModels((res.data as { models: Model[] }).models);
        return true;
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    return false;
  };

  const saveModelDraft = async (draft: ModelDraft): Promise<string | null> => {
    const res = await conn.command({ type: "bridge_save_model", draft });
    if (!res.success) return res.error ?? "保存失败";
    setModelEditor(null);
    pushToast("已保存模型");
    void loadModelsConfig();
    void reloadModels().then((ok) => {
      if (!ok) pushToast("重启后未能读取模型列表，请稍后刷新页面", true);
    });
    return null;
  };

  const deleteCustomModel = async (entry: ModelEntry): Promise<void> => {
    setModelToDelete(null);
    const res = await conn.command({ type: "bridge_delete_model", provider: entry.provider, modelId: entry.id });
    if (!res.success) {
      pushToast(res.error ?? "删除失败", true);
      return;
    }
    pushToast("已删除模型");
    void loadModelsConfig();
    void reloadModels();
  };

  // Full rehydration after session switch / fork / reconnect (F-01 again).
  // `resetUi` drops extension dialogs, status chips, widgets and the retry
  // banner: they belong to the session being left. A compaction rehydrate
  // keeps them, since its dialog is still pending in the same session.
  const rehydrate = async (options?: { resetUi?: boolean }): Promise<void> => {
    const gen = ++rehydrateSeq.current;
    if (options?.resetUi) {
      setDialogQueue([]);
      setStatuses(new Map());
      setWidgets(new Map());
      setRetry(null);
    }
    // Only the per-turn derivation is stale; the live queue is not part of the
    // snapshot and must survive a compaction rehydrate.
    tools.beginHydrate();
    todo.clear();
    // A message that finishes while the snapshot is in flight makes it stale:
    // the bridge stops replaying at message_end, so neither the snapshot nor
    // the replay carries it. Detect that and ask once more (see below).
    const endsBefore = streamEndSeq.current;
    const [stateRes, messagesRes] = await Promise.all([
      conn.command({ type: "get_state" }),
      conn.command({ type: "get_messages" }),
    ]);
    // A newer rehydrate started (rapid session switching): its snapshot wins.
    if (gen !== rehydrateSeq.current) return;
    if (!stateRes.success || !messagesRes.success) {
      // Never leave a half-applied snapshot: the sidebar may already point at
      // the new session while the body would still show the old transcript.
      store.reset();
      tools.clear();
      setRunPhase("idle");
      pushToast(stateRes.error ?? messagesRes.error ?? "会话恢复失败", true);
      return;
    }
    const data = stateRes.data as {
      model?: Model;
      thinkingLevel?: string;
      isStreaming?: boolean;
      isCompacting?: boolean;
      pendingMessageCount?: number;
      sessionName?: string;
      sessionFile?: string;
      autoCompactionEnabled?: boolean;
      steeringMode?: string;
      followUpMode?: string;
    };
    store.setState({
      model: data.model ?? null,
      thinkingLevel: data.thinkingLevel ?? null,
      isStreaming: data.isStreaming ?? false,
      sessionName: data.sessionName ?? null,
      sessionFile: data.sessionFile ?? null,
      autoCompactionEnabled: data.autoCompactionEnabled ?? null,
      steeringMode: data.steeringMode ?? null,
      followUpMode: data.followUpMode ?? null,
    });
    // A turn that is already running keeps running across a page reload and
    // across session switches (each session has its own pi runtime): restore
    // the running state so the stop button and status dot come back.
    setRunPhase(data.isStreaming ? "running" : "idle");
    setCompacting(data.isCompacting === true);
    // Steering/follow-up texts are pi-internal; the count is not, so a queued
    // message still shows as queued after a reload (F-01).
    tools.setPendingCount(data.pendingMessageCount ?? null);
    applyMessages((messagesRes.data as { messages: AgentMessage[] }).messages);
    // A session (and possibly cwd) switch invalidates the open preview path.
    closePreview();
    if (streamEndSeq.current !== endsBefore) {
      const again = await conn.command({ type: "get_messages" });
      if (gen !== rehydrateSeq.current) return;
      if (again.success) applyMessages((again.data as { messages: AgentMessage[] }).messages);
    }
    // The snapshot has landed, so ask the bridge for the records of the turn
    // still streaming (page reload / session switch in the middle of a run).
    // They arrive before this response and land in the store applied above.
    await conn.command({ type: "bridge_resume" });
    if (gen !== rehydrateSeq.current) return;
    // Messages before the last compaction are not in get_messages anymore.
    // Keep them ready so "load earlier" can reach past the boundary.
    const entriesRes = await conn.command({ type: "get_entries" });
    if (gen !== rehydrateSeq.current) return;
    if (entriesRes.success) {
      const entries = entriesRes.data as { entries?: SessionEntryRecord[]; leafId?: string | null };
      store.setEarlier(droppedMessages(entries.entries ?? [], entries.leafId ?? null));
    }
    await refreshStats();
  };

  useEffect(() => {
    let everOpened = false;
    const unsubState = conn.onState((state) => {
      setConnState(state);
      // Records broadcast while the socket was down are gone (the bridge drops
      // them for a client that is not there), so a reopened socket re-aligns
      // from get_state/get_messages instead of trusting the local copy.
      if (state === "open") {
        if (everOpened) void rehydrate({ resetUi: true });
        everOpened = true;
      }
    });
    // Content a snapshot can miss: a message that finalizes while get_messages
    // is in flight is in neither the snapshot nor the replay (see rehydrate).
    const unsubStreamEnd = conn.onRecord((record) => {
      if (
        record.type === "message_end" ||
        record.type === "tool_execution_end" ||
        record.type === "agent_settled"
      ) {
        streamEndSeq.current++;
      }
    });
    // M4 lifecycle/notice records (not protocol events, bridge-owned).
    const unsubLifecycle = conn.onRecord((record) => {
      const type = record.type;
      if (type === "pi_exited") {
        const ev = record as { code?: number | null; signal?: string | null };
        setPiExited({ code: ev.code ?? null, signal: ev.signal ?? null });
        setRunPhase("idle");
      } else if (type === "pi_started") {
        setPiError(null);
        // The lifecycle record carries pi's cwd; it changes when a session is
        // created in another directory, so the sidebar dialog can default to it.
        const cwd = (record as { cwd?: string }).cwd;
        if (cwd) {
          setPiCwd(cwd);
          reportPiCwd(cwd);
          closePreview();
        }
        if (piExitedRef.current) {
          pushToast("pi 已重启，正在恢复会话");
          setPiExited(null);
          // The extension dialogs of the dead process can never be answered.
          void rehydrate({ resetUi: true });
        }
        // Protocol-match hint (PRD: 协议回退): piVersion empty = probe failed.
        if ((record as { piVersion?: string }).piVersion === "") {
          pushToast("pi 版本未知，协议可能不匹配", true);
        }
      } else if (type === "pi_error") {
        // Spawn/attach failed bridge-side: without this the UI keeps looking
        // connected while every command answers "pi process is not running".
        const message = (record as { message?: string }).message ?? "未知错误";
        setPiError(message);
        setRunPhase("idle");
        pushToast(`pi 出错：${message}`, true);
      } else if (type === "bridge_notice") {
        if (record.notice === "taken_over") {
          setReadOnly(true);
          pushToast("已在新的标签页接管，本页只读", true);
        }
        if (record.notice === "active") {
          setReadOnly(false);
          pushToast("已接管控制权");
        }
        if (record.notice === "pi_restarting") pushToast("正在重启 pi…");
      }
    });
    const unsubRecords = conn.onRecord(
      bindRecords(store, tools, todo, {
        onDisposition: (d: Disposition) => {
          pushToast(
            d === "started" ? "已开始运行" : d === "queued" ? "已加入队列" : "已交给扩展处理",
          );
        },
        onRunPhase: (phase: RunPhase) => {
          setRunPhase(phase);
          if (phase === "idle") void refreshStats();
        },
        onUiRequest: (record) => {
          const req = record as { method?: string; id?: string };
          const method = req.method ?? "";
          switch (method) {
            case "select":
            case "confirm":
            case "input":
            case "editor": {
              const req = record as ExtensionUiDialog;
              setDialogQueue((q) => {
                // Already queued (e.g. reconnect re-request)? Keep the first.
                if (q.some((d) => d.id === req.id)) return q;
                // Tag it with the session it came from: a reply is only
                // meaningful to the pi runtime attached then.
                return [...q, { ...req, sessionFile: store.state.sessionFile }];
              });
              break;
            }
            case "notify": {
              const n = record as { message?: string; notifyType?: string };
              pushToast(n.message ?? "", n.notifyType === "error" || n.notifyType === "warning");
              break;
            }
            case "setStatus": {
              const s = record as { statusKey?: string; statusText?: string };
              setStatuses((prev) => {
                const next = new Map(prev);
                if (s.statusText) next.set(s.statusKey ?? "", s.statusText);
                else next.delete(s.statusKey ?? "");
                return next;
              });
              break;
            }
            case "setWidget": {
              const w = record as { widgetKey?: string; widgetLines?: string[]; widgetPlacement?: string };
              setWidgets((prev) => {
                const next = new Map(prev);
                if (w.widgetLines) {
                  next.set(w.widgetKey ?? "", { lines: w.widgetLines, placement: w.widgetPlacement ?? "aboveEditor" });
                } else next.delete(w.widgetKey ?? "");
                return next;
              });
              break;
            }
            case "setTitle":
              document.title = (record as { title?: string }).title ?? "Pi Web";
              break;
            case "set_editor_text":
              setInjected({ v: ++injectSeq.current, text: (record as { text?: string }).text ?? "" });
              break;
          }
        },
        onToast: pushToast,
        onRetry: setRetry,
        onCompacting: setCompacting,
        onCompactionEnd: () => {
          void refreshStats();
          void rehydrate();
        },
      }),
    );

    conn.connect(wsUrl());

    const unsubSystemTheme = watchSystemTheme((t) => setTheme(t));

    void (async () => {
      // Wait for open before hydrating; commands fail while connecting.
      await new Promise<void>((resolve) => {
        const check = (): void => {
          if (connStateRef.current === "open") resolve();
          else setTimeout(check, 100);
        };
        check();
      });
      try {
        const [modelsRes, levelsRes, commandsRes, customRes] = await Promise.all([
          conn.command({ type: "get_available_models" }),
          conn.command({ type: "get_available_thinking_levels" }),
          conn.command({ type: "get_commands" }),
          conn.command({ type: "bridge_models_config" }),
        ]);
        if (modelsRes.success) {
          const { models: list } = modelsRes.data as { models: Model[] };
          setModels(list);
        }
        if (customRes.success) setCustomModels(customRes.data as ModelsConfigSnapshot);
        if (levelsRes.success) {
          setThinkingLevels(levelsRes.data as { levels: string[] });
        }
        if (commandsRes.success) {
          const { commands: list } = commandsRes.data as { commands: CommandInfo[] };
          setCommands(list);
        }
        await rehydrate();
      } catch {
        pushToast("会话恢复失败，请刷新重试", true);
      }
    })();

    return () => {
      unsubState();
      unsubStreamEnd();
      unsubLifecycle();
      unsubRecords();
      unsubSystemTheme();
      conn.close();
    };
  }, []);

  // Esc aborts a run (M4 keybinding), unless a modal is open.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      // Another layer handled this Escape (Git panel close, find bar, diff
      // overlay); aborting the run on top of that was never the intent.
      if (e.defaultPrevented) return;
      if (dialog || modelEditor !== null || modelToDelete !== null) return;
      if (runningRef.current && !readOnlyRef.current && matchesKey(e, DEFAULT_KEYBINDINGS.abort)) {
        e.preventDefault();
        setRunPhase("stopping");
        void conn.command({ type: "abort" });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [dialog, modelEditor, modelToDelete]);

  const running = runPhase !== "idle";
  const state = store.state;
  // The queue texts are pi-internal: before the first queue_update the bar
  // shows the count get_state reported, so a reload keeps it visible.
  const queueCount = tools.pendingCount ?? tools.steering.length + tools.followUp.length;
  // Both subscriptions exist for their re-render, not their value: the queue
  // bar and the session name are read from the stores during render, so the
  // shell has to re-render when either store changes.
  void version;
  void toolVersion;

  const forkFrom = async (text: string, occurrence: number): Promise<void> => {
    const res = await conn.command({ type: "get_fork_messages" });
    if (!res.success) {
      pushToast(res.error ?? "获取分叉点失败", true);
      return;
    }
    const { messages } = res.data as { messages: { entryId: string; text: string }[] };
    // Text alone is ambiguous when the same prompt was sent twice; the
    // occurrence index (nth identical user message) pins the exact fork point.
    const matches = messages.filter((m) => m.text === text);
    const match = matches[Math.min(occurrence, matches.length - 1)];
    if (!match) {
      pushToast("未找到该消息的分叉点", true);
      return;
    }
    const forkRes = await conn.command({ type: "fork", entryId: match.entryId });
    if (forkRes.success) {
      const data = forkRes.data as { cancelled?: boolean };
      if (data.cancelled) pushToast("分叉被扩展取消", true);
      else {
        pushToast("已分叉");
        await rehydrate({ resetUi: true });
      }
    } else {
      pushToast(forkRes.error ?? "分叉失败", true);
    }
  };

  const respondUi = (value: string | undefined, confirmed: boolean | undefined): void => {
    if (!dialog) return;
    // Only the attached tab may answer, and only for the session the dialog
    // came from: the new session's pi would drop an unknown id and leave the
    // old extension waiting forever.
    const dropDialog = (): void => setDialogQueue((q) => q.filter((d) => d.id !== dialog.id));
    if (readOnly) {
      dropDialog();
      pushToast("本页只读，无法回复扩展", true);
      return;
    }
    if (dialog.sessionFile !== store.state.sessionFile) {
      dropDialog();
      pushToast("该对话框属于已离开的会话", true);
      return;
    }
    const response: ExtensionUiResponse =
      dialog.method === "confirm"
        ? { type: "extension_ui_response", id: dialog.id, confirmed }
        : value === undefined
          ? { type: "extension_ui_response", id: dialog.id, cancelled: true }
          : { type: "extension_ui_response", id: dialog.id, value };
    // Must go out verbatim: command() would overwrite the request id with a
    // webui correlation id, and pi would drop the reply as unknown.
    conn.send(response);
    // Pop only the answered dialog; any remaining queued ones surface next.
    dropDialog();
  };

  const send = async (
    mode: DeliveryMode,
    text: string,
    images: { data: string; mimeType: string }[],
  ): Promise<void> => {
    // steer/followUp are dedicated commands valid while running (F-16);
    // queue mode is the plain prompt (pi queues it during a run).
    if (mode === "steer" && running) {
      const res = await conn.command({
        type: "steer",
        message: text,
        ...(images.length > 0 ? { images } : {}),
      });
      if (!res.success) pushToast(res.error ?? "插话失败", true);
      return;
    }
    if (mode === "followUp" && running) {
      const res = await conn.command({
        type: "follow_up",
        message: text,
        ...(images.length > 0 ? { images } : {}),
      });
      if (!res.success) pushToast(res.error ?? "排队失败", true);
      return;
    }
    // prompt without streamingBehavior errors while pi is streaming
    // (rpc-commands.md), so queue mode must declare followUp then.
    const res = await conn.command({
      type: "prompt",
      message: text,
      ...(running ? { streamingBehavior: "followUp" } : {}),
      ...(images.length > 0 ? { images } : {}),
    });
    if (!res.success) pushToast(res.error ?? "发送失败", true);
  };

  return (
    <>
      <Topbar
        connState={connState}
        running={running}
        compacting={compacting}
        sessionName={state.sessionName}
        sessionTotals={sessionTotals}
        contextUsage={contextUsage}
        onCompact={async () => {
          const res = await conn.command({ type: "compact" });
          if (!res.success) pushToast(res.error ?? "压缩失败", true);
        }}
        gitOpen={showGit}
        onToggleGit={() => setShowGit(!showGit)}
        onToggleTheme={() => setTheme(toggleTheme())}
        theme={theme}
        sidebarOpen={sidebarOpen}
        onToggleSidebar={() => setSidebarOpen(!sidebarOpen)}
        todoOpen={panelOpen}
        onToggleTodo={() => {
          if (panelOpen) {
            closePreview();
            setTodoOpen(false);
          } else {
            setTodoOpen(true);
          }
        }}
      />
      <MessageStream
        // A different session is a different view: remounting drops the scroll
        // position and the visible slice of the session left behind.
        key={store.epoch}
        running={running}
        theme={theme}
        onFork={(text, occurrence) => void forkFrom(text, occurrence)}
      />
      {piError ? (
        <ProblemBanner>{`pi 未能启动：${piError}（请检查 bridge 日志后刷新）`}</ProblemBanner>
      ) : null}
      {piExited ? (
        <ProblemBanner>
          {`pi 已退出（code ${piExited.code ?? "?"}${piExited.signal ? ` · ${piExited.signal}` : ""}），bridge 将自动重启；如未恢复请手动刷新`}
        </ProblemBanner>
      ) : null}
      {readOnly ? <ProblemBanner>本页已被新标签页接管，处于只读模式</ProblemBanner> : null}
      {queueCount > 0 ? (
        <QueueBar
          count={queueCount}
          onClear={async () => {
            const res = await conn.command({ type: "clear_queue" });
            if (res.success) pushToast("已清空队列");
            else pushToast(res.error ?? "清空队列失败", true);
          }}
        />
      ) : null}
      {retry ? (
        <RetryBanner
          retry={retry}
          onCancel={async () => {
            await conn.command({ type: "abort_retry" });
            setRetry(null);
          }}
        />
      ) : null}
      <WidgetArea widgets={widgets} />
      <Composer
        running={running}
        commands={commands}
        injected={injected}
        readOnly={readOnly}
        theme={theme}
        model={state.model}
        models={models}
        customEntries={customModels?.entries ?? []}
        thinkingLevel={state.thinkingLevel}
        thinkingLevels={thinkingLevels?.levels ?? null}
        onSetModel={async (provider, modelId) => {
          const res = await conn.command({ type: "set_model", provider, modelId });
          if (res.success) {
            store.setState({ model: res.data as Model });
            // Levels belong to the model: a reasoning model offers more than the
            // "off" a plain one does, so the picker's level row follows along.
            const levelsRes = await conn.command({ type: "get_available_thinking_levels" });
            if (levelsRes.success) setThinkingLevels(levelsRes.data as { levels: string[] });
          } else {
            pushToast(res.error ?? "切换模型失败", true);
          }
        }}
        onSetThinking={async (level) => {
          const res = await conn.command({ type: "set_thinking_level", level });
          if (res.success) store.setState({ thinkingLevel: level });
          else pushToast(res.error ?? "切换推理档失败", true);
        }}
        onAddModel={() => setModelEditor({ entry: null })}
        onEditModel={(entry) => setModelEditor({ entry })}
        onDeleteModel={(entry) => setModelToDelete(entry)}
        onStop={async () => {
          setRunPhase("stopping");
          await conn.command({ type: "abort" });
        }}
        onSendWithMode={(mode, text, images) => void send(mode, text, images)}
      />
      <StatusChips statuses={statuses} />
      {showGit ? <GitView onClose={() => setShowGit(false)} /> : null}
      {sidebarOpen ? (
        <Sidebar
          conn={conn}
          store={store}
          piCwd={piCwd}
          readOnly={readOnly}
          onSwitched={() => {
            // The Git drawer follows the attached cwd, so after a switch it
            // would show another repo.
            setShowGit(false);
            // Extension dialogs, status chips, widgets and the retry banner
            // belong to the session being left.
            void rehydrate({ resetUi: true });
          }}
          onToast={pushToast}
        />
      ) : null}
      {panelOpen ? (
        <RightPanel
          todo={todo}
          preview={preview}
          theme={theme}
          onBack={() => {
            closePreview();
            setTodoOpen(true);
          }}
          onClose={() => {
            closePreview();
            setTodoOpen(false);
          }}
          onToast={pushToast}
        />
      ) : null}
      {dialog ? <ExtensionDialog key={dialog.id} dialog={dialog} onRespond={respondUi} /> : null}
      {modelEditor === null ? null : (
        <ModelEditor
          snapshot={customModels}
          entry={modelEditor.entry}
          defaultProvider={state.model?.provider ?? null}
          availableProviders={[...new Set(models.map((m) => m.provider))]}
          running={running}
          onCancel={() => setModelEditor(null)}
          onSave={saveModelDraft}
        />
      )}
      {modelToDelete === null ? null : (
        <ModelDeleteDialog
          entry={modelToDelete}
          onCancel={() => setModelToDelete(null)}
          onConfirm={() => void deleteCustomModel(modelToDelete)}
        />
      )}
      {/* Live region: a toast is the only feedback for some actions (a failed
          copy, a rejected command), so screen readers must announce it. */}
      <div class="toast-stack" role="status" aria-live="polite" aria-atomic="false">
        {toasts.map((t) => (
          <div key={t.id} class={`toast${t.err ? " err" : ""}`}>
            {t.text}
          </div>
        ))}
      </div>
      {/* One tooltip card for the whole page; every `data-tip` element finds it. */}
      <TooltipLayer />
    </>
  );
}