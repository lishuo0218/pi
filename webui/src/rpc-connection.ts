// WebSocket JSONL client: correlate command ids with responses, fan out all
// records to listeners, auto-reconnect with backoff (PRD F-01/M4).
import type { ResponseRecord, WireRecord } from "./protocol";

export type Command = Record<string, unknown> & { type: string };

type Listener = (record: WireRecord) => void;

export type ConnState = "connecting" | "open" | "closed";

/** Default response deadline; a command that never answers must not hang the UI. */
const COMMAND_TIMEOUT_MS = 30_000;

/**
 * Commands that legitimately run for minutes (a manual compaction, a session
 * switch that spawns pi). Their real completion signal is a later record
 * (compaction_end / the attach response), so the deadline is only a backstop
 * against a response that never comes at all.
 */
const LONG_RUNNING_TIMEOUT_MS = 10 * 60_000;

/** Commands that get the backstop deadline instead of the normal one. */
const LONG_RUNNING_COMMANDS = new Set([
  "compact",
  "clone",
  "fork",
  "switch_session",
  "new_session",
  "export_html",
  // Bridge-side commands that spawn pi, or wait on the user (native folder
  // dialog); their own completion is the signal.
  "bridge_attach",
  "bridge_new_session",
  "bridge_restart_pi",
  "bridge_pick_dir",
]);

type Pending = {
  command: string;
  resolve: (response: ResponseRecord) => void;
  timer: ReturnType<typeof setTimeout> | null;
};

export class RpcConnection {
  private ws: WebSocket | null = null;
  private nextId = 0;
  private pending = new Map<string, Pending>();
  private listeners = new Set<Listener>();
  private stateListeners = new Set<(state: ConnState) => void>();
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private retryDelayMs = 500;
  private closedByUser = false;
  private currentState: ConnState = "connecting";
  private readonly timeoutMs: number;

  /** `timeoutMs` exists for tests; the UI uses the default deadline. */
  constructor(options?: { timeoutMs?: number }) {
    this.timeoutMs = options?.timeoutMs ?? COMMAND_TIMEOUT_MS;
  }

  /** Latest connection state; lets late-mounting components skip the wait. */
  get state(): ConnState {
    return this.currentState;
  }

  connect(url: string): void {
    this.closedByUser = false;
    this.open(url);
  }

  private open(url: string): void {
    // A reconnect timer and an explicit connect can overlap. The socket being
    // replaced is closed first, and its callbacks are dropped: a late `onclose`
    // from it would otherwise null `this.ws` and fail every command in flight on
    // the connection that replaced it.
    const previous = this.ws;
    this.ws = null;
    if (previous !== null) {
      previous.onopen = null;
      previous.onmessage = null;
      previous.onclose = null;
      previous.onerror = null;
      previous.close();
    }
    this.setState("connecting");
    const ws = new WebSocket(url);
    this.ws = ws;
    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.retryDelayMs = 500;
      this.setState("open");
    };
    ws.onmessage = (event) => {
      if (this.ws !== ws) return;
      let record: WireRecord;
      try {
        record = JSON.parse(String(event.data)) as WireRecord;
      } catch {
        return;
      }
      if (record.type === "response") {
        const response = record as ResponseRecord;
        const id = typeof response.id === "string" ? response.id : undefined;
        const entry = id ? this.pending.get(id) : undefined;
        if (id && entry) {
          this.settle(id, entry, response);
        }
      } else if (record.type === "bridge_error") {
        // The bridge rejected a command it could not forward (no live pi).
        // Resolve it as a failed response so callers do not hang.
        const id = typeof record.for === "string" ? record.for : undefined;
        const entry = id ? this.pending.get(id) : undefined;
        if (id && entry) {
          this.settle(id, entry, {
            type: "response",
            command: entry.command,
            success: false,
            id,
            error: typeof record.error === "string" ? record.error : "bridge error",
          });
        }
      }
      for (const listener of this.listeners) listener(record);
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.failPending();
      this.setState("closed");
      if (!this.closedByUser) this.scheduleReconnect(url);
    };
    ws.onerror = () => {
      // onclose follows; nothing else to do here.
    };
  }

  /** Reject in-flight commands so callers never hang on a dead socket. */
  private failPending(): void {
    for (const [id, entry] of [...this.pending]) {
      this.settle(id, entry, { type: "response", command: entry.command, success: false, error: "连接已断开" });
    }
  }

  /** Resolve a pending command exactly once and stop its deadline. */
  private settle(id: string, entry: Pending, response: ResponseRecord): void {
    if (!this.pending.delete(id)) return;
    if (entry.timer) clearTimeout(entry.timer);
    entry.resolve(response);
  }

  private scheduleReconnect(url: string): void {
    if (this.retryTimer) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.retryDelayMs = Math.min(this.retryDelayMs * 2, 8000);
      this.open(url);
    }, this.retryDelayMs);
  }

  close(): void {
    this.closedByUser = true;
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    const ws = this.ws;
    this.ws = null;
    if (ws !== null) {
      // The close below would report through these; the state is set here instead.
      ws.onopen = null;
      ws.onmessage = null;
      ws.onclose = null;
      ws.onerror = null;
      ws.close();
    }
    this.failPending();
    this.setState("closed");
  }

  /**
   * Send a command; resolves with its correlated response. Never rejects: a
   * disconnected socket or a missed deadline resolves a failed response, so
   * every caller has one error path (`res.success === false`).
   */
  command(command: Command): Promise<ResponseRecord> {
    const id = `webui-${++this.nextId}`;
    const record = { ...command, id };
    return new Promise((resolve) => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
        resolve({ type: "response", command: command.type, success: false, id, error: "连接已断开" });
        return;
      }
      const entry: Pending = { command: command.type, resolve, timer: null };
      const deadline = LONG_RUNNING_COMMANDS.has(command.type)
        ? LONG_RUNNING_TIMEOUT_MS
        : this.timeoutMs;
      entry.timer = setTimeout(() => {
        this.settle(id, entry, {
          type: "response",
          command: command.type,
          success: false,
          id,
          error: "命令超时，未收到 pi 的响应",
        });
      }, deadline);
      this.pending.set(id, entry);
      this.ws.send(JSON.stringify(record));
    });
  }

  /** Send a record verbatim: no id injection, no response tracking. Used
   * for extension_ui_response replies — they must keep the id of the
   * original extension_ui_request, and pi never echoes a response. */
  send(record: Command): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(record));
    return true;
  }

  onRecord(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  onState(listener: (state: ConnState) => void): () => void {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  }

  private setState(state: ConnState): void {
    this.currentState = state;
    for (const listener of this.stateListeners) listener(state);
  }
}
