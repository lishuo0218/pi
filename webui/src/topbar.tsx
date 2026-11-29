// The top bar: session title, connection state, run state, context usage and
// the panel toggles. It draws only from props; the shell owns every action.
import type { JSX } from "preact";
import type { ConnState } from "./rpc-connection";
import { IconColumns, IconGit, IconMenu, IconMoon, IconSun } from "./icons";
import { Logo } from "./logo";
import type { Theme } from "./theme";

/** Context window usage reported by get_session_stats; null before the first answer. */
export type ContextUsage = { tokens: number; contextWindow: number; percent: number } | null;

/** Full-session token and cost totals (F-17), shown next to the context usage. */
export type SessionTotals = { input: number; output: number; cost: number } | null;

/** Format a token count for display. */
function fmtTokens(n: number): string {
  return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);
}

export function Topbar(props: {
  connState: ConnState;
  running: boolean;
  compacting: boolean;
  sessionName: string | null;
  sessionTotals: SessionTotals;
  contextUsage: ContextUsage;
  onCompact: () => void;
  onToggleGit: () => void;
  gitOpen: boolean;
  onToggleTheme: () => void;
  theme: Theme;
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  todoOpen: boolean;
  onToggleTodo: () => void;
}): JSX.Element {
  return (
    <header class="topbar">
      <button
        class={`topbar-btn${props.sidebarOpen ? " active" : ""}`}
        data-tip={props.sidebarOpen ? "收起会话侧栏" : "展开会话侧栏"}
        onClick={props.onToggleSidebar}
      >
        <IconMenu size={14} /> 会话
      </button>
      <button
        class={`topbar-btn${props.todoOpen ? " active" : ""}`}
        data-tip={props.todoOpen ? "收起 ToDo 与文件侧栏" : "展开 ToDo 与文件侧栏"}
        onClick={props.onToggleTodo}
      >
        <IconColumns size={14} /> ToDo
      </button>
      <span class="title">
        <Logo size={22} />
        <span class="title-text">{props.sessionName ?? "Pi"}</span>
      </span>
      <span
        class={`status-dot ${props.running ? "running" : "idle"}`}
        data-tip={props.running ? "运行中" : "空闲"}
      />
      {props.compacting ? <span class="ctx-usage" data-tip="正在压缩上下文，请稍候">压缩中…</span> : null}
      {props.sessionTotals === null ? null : (
        <span class="session-cost">
          {`↑${fmtTokens(props.sessionTotals.input)} ↓${fmtTokens(props.sessionTotals.output)} · $${props.sessionTotals.cost.toFixed(4)}`}
        </span>
      )}
      {props.contextUsage ? (
        <span
          class="ctx-usage"
          data-tip={`${props.contextUsage.tokens} / ${props.contextUsage.contextWindow} tokens`}
        >
          上下文 {props.contextUsage.percent}%
        </span>
      ) : null}
      <button class="topbar-btn" data-tip="压缩上下文" onClick={props.onCompact} disabled={props.running}>
        压缩
      </button>
      <button
        class={`topbar-btn${props.gitOpen ? " active" : ""}`}
        data-tip={props.gitOpen ? "关闭 Git 视图（Esc）" : "打开 Git 视图"}
        onClick={props.onToggleGit}
      >
        <IconGit size={14} /> Git
      </button>
      <button
        class="topbar-btn"
        data-tip={props.theme === "dark" ? "切换到亮色" : "切换到暗色"}
        aria-label="切换主题"
        onClick={props.onToggleTheme}
      >
        {props.theme === "dark" ? <IconSun size={14} /> : <IconMoon size={14} />}
      </button>
      <span class={`conn-badge${props.connState === "open" ? "" : " off"}`}>
        {props.connState === "open" ? "已连接" : props.connState === "connecting" ? "连接中…" : "已断开，重连中"}
      </span>
    </header>
  );
}