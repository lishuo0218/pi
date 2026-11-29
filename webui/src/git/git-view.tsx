// Git sidebar (F-29): a left column that takes its width from the message stream
// and holds the commit box, the changed files and the history; the selected patch
// or commit opens in a diff overlay to its right. Esc closes the overlay first,
// then the panel; writes stop here for confirmation.
import { useCallback, useEffect, useRef } from "preact/hooks";
import { useSyncExternalStore } from "preact/compat";
import type { JSX } from "preact";
import type { GitDiffMode, GitFile, GitSide, GitStatus } from "../../bridge/git/types";
import { GitChanges } from "./changes";
import { GitCommitBox } from "./commit";
import { GitDiffView, type HunkActions } from "./diff-view";
import { GitCommitDetail } from "./commit-detail";
import { GitHistory } from "./history";
import { GitStore } from "./store";

/** Why the repository could not be read, in the words that help the user act. */
function setupMessage(error: string, code: string): string {
  switch (code) {
    case "not-a-repo":
      return "当前目录不是 git 仓库（或还没有 git 仓库）。在这里执行 git init 后再打开。";
    case "git-missing":
      return "找不到 git 可执行文件，请先安装 git。";
    case "index-locked":
      return "另一个 git 进程正在写入索引，稍后重试。";
    case "timeout":
      return "git 命令超时，仓库可能过大或磁盘很慢。";
    default:
      return error;
  }
}

/**
 * Tooltip of a tracking button: the reason it is off, or what it would do. Both
 * need a branch that tracks a remote, so the missing-upstream case names the one
 * command that fixes it.
 */
function trackingHint(kind: "拉取" | "推送", status: GitStatus | null, enabled: boolean): string {
  if (status === null) return `仓库状态未知，暂不能${kind}`;
  if (status.detached) return `游离 HEAD 状态无法${kind}`;
  if (status.upstream === null) {
    return `当前分支没有上游，先在终端执行 git push -u origin ${status.branch ?? "<分支>"}`;
  }
  if (kind === "推送") {
    return enabled ? `推送 ${status.branch} 到 ${status.upstream}` : "没有待推送的提交";
  }
  return enabled ? `拉取 ${status.upstream}（仅快进，分叉时拒绝）` : "没有需要拉取的提交";
}

export function GitView({ onClose }: { onClose: () => void }): JSX.Element {
  const storeRef = useRef<GitStore | null>(null);
  if (storeRef.current === null) storeRef.current = new GitStore();
  const store = storeRef.current;
  useSyncExternalStore(
    (callback) => store.subscribe(callback),
    () => store.version,
  );

  // A commit patch is one continuous scroll, so the detail above it highlights
  // whichever file the reader scrolled into.
  const followCommitFile = useCallback((path: string | null) => store.followCommitFile(path), [store]);

  useEffect(() => {
    store.start();
    return () => store.dispose();
  }, [store]);

  // Capture phase so the view's Esc wins over the app's own handlers. A control
  // marked `data-esc` consumes Escape itself (the history search clears), and
  // the diff pane's find bar stops its own Escape.
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      const target = event.target;
      if (target instanceof HTMLElement && target.dataset.esc !== undefined) return;
      event.preventDefault();
      if (store.confirm !== null) {
        store.cancelConfirm();
        return;
      }
      // The diff overlay is a layer of its own: Esc closes it before the panel.
      if (store.selection !== null) {
        store.clearSelection();
        return;
      }
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [store, onClose]);

  const status = store.readyStatus;
  const selection = store.selection;
  const diffState = store.diff;

  // The tracking state behind the three network buttons. push and pull need a
  // branch that tracks a remote, so they say why they are off instead of failing
  // after a round trip.
  const branch = status === null || status.detached || status.unborn ? null : status.branch;
  const upstream = status === null ? null : status.upstream;
  const tracked = branch !== null && upstream !== null;
  const canFetch = status !== null && !store.busy;
  const canPull = tracked && !store.busy && (status?.behind ?? 0) > 0;
  const canPush = tracked && !store.busy && (status?.ahead ?? 0) > 0;

  /** The file the open patch belongs to, for its header and its actions. */
  const openFile: GitFile | null =
    selection !== null && selection.kind === "file" && status !== null
      ? (status.files.find((file) => file.path === selection.path) ?? null)
      : null;
  const openPath = selection !== null && selection.kind === "file" ? selection.path : null;
  const openMode: GitDiffMode | null = selection !== null && selection.kind === "file" ? selection.mode : null;
  /** One side of the index, the only modes a hunk can be staged from. */
  const hunkSide: GitSide | null = openMode === "index" || openMode === "worktree" ? openMode : null;
  const hasIndex = openFile !== null && openFile.index !== ".";
  const hasWorktree = openFile !== null && (openFile.worktree !== "." || openFile.untracked);
  const canHunk =
    hunkSide !== null &&
    diffState.kind === "ready" &&
    !diffState.diff.truncated &&
    diffState.diff.files.some((file) => file.hunks.length > 0) &&
    openFile !== null &&
    openFile.conflict === null;
  const hunkActions: HunkActions | null =
    canHunk && openPath !== null && hunkSide !== null
      ? (hunk: number) => (
          <span class="gv-hunk-btns">
            {hunkSide === "worktree" ? (
              <button
                class="gv-mini"
                disabled={store.busy}
                title="只暂存这一块"
                onClick={() => void store.hunk(openPath, hunkSide, hunk, "stage")}
              >
                暂存
              </button>
            ) : (
              <button
                class="gv-mini"
                disabled={store.busy}
                title="从索引中撤出这一块"
                onClick={() => void store.hunk(openPath, hunkSide, hunk, "unstage")}
              >
                取消暂存
              </button>
            )}
            {openFile?.untracked ? null : (
              <button
                class="gv-mini danger"
                disabled={store.busy}
                title="丢弃这一块"
                onClick={() =>
                  store.requestDiscardFile(openPath, hunkSide, hunk, `丢弃 ${openPath} 的这一个改动块？`)
                }
              >
                丢弃
              </button>
            )}
          </span>
        )
      : null;


  return (
    <>
      <aside class="gv" aria-label="Git 面板">
        <header class="gv-head">
          <div class="gv-head-row">
            <span class="gv-head-title">Git</span>
            {status === null ? null : (
              <span class="gv-branch">
                {status.detached ? "detached HEAD" : (status.branch ?? "（未命名分支）")}
                {status.unborn ? "（无提交）" : ""}
                {status.upstream === null ? "" : ` → ${status.upstream}`}
                {status.ahead === 0 && status.behind === 0 ? "" : `  ↑${status.ahead} ↓${status.behind}`}
              </span>
            )}
            <span class="gv-head-spacer" />
            <button class="gv-head-btn" title="关闭（Esc）" onClick={onClose}>
              关闭
            </button>
          </div>
          <div class="gv-head-row">
            <button
              class="gv-head-btn"
              disabled={!canFetch}
              title="获取远程更新（git fetch --prune）"
              onClick={() => void store.fetchRemote()}
            >
              获取
            </button>
            <button
              class="gv-head-btn"
              disabled={!canPull}
              title={trackingHint("拉取", status, canPull)}
              onClick={() => void store.pull()}
            >
              拉取
            </button>
            <button
              class="gv-head-btn gv-primary"
              disabled={!canPush}
              title={trackingHint("推送", status, canPush)}
              onClick={() => {
                if (branch !== null && upstream !== null) store.requestPush(branch, upstream);
              }}
            >
              推送
              {status === null || status.ahead === 0 ? "" : ` ${status.ahead}`}
            </button>
            <button class="gv-head-btn" title="刷新" onClick={() => void store.refreshStatus()}>
              刷新
            </button>
          </div>
        </header>

        {store.notice === null ? null : (
          <div class={`gv-notice${store.notice.level === "error" ? " err" : ""}`}>{store.notice.text}</div>
        )}

        {store.status.kind === "loading" ? (
          <p class="gv-empty pad">读取仓库…</p>
        ) : store.status.kind === "error" ? (
          <div class="gv-setup">
            <p class="gv-setup-text">{setupMessage(store.status.error, store.status.code)}</p>
            <p class="gv-setup-detail">{store.status.error}</p>
            <button class="gv-head-btn" onClick={() => void store.refreshStatus()}>
              重试
            </button>
          </div>
        ) : (
          <div class="gv-body">
            <div class="gv-side">
              <GitCommitBox store={store} status={store.status.status} />
              <GitChanges store={store} status={store.status.status} />
            </div>

            <GitHistory store={store} />
          </div>
        )}
      </aside>

      {selection === null ? null : (
        <section class="gv-main" aria-label="diff 面板">
          <button
            class="gv-main-close"
            title="关闭 diff（Esc）"
            aria-label="关闭 diff"
            onClick={() => store.clearSelection()}
          >
            ✕
          </button>
          <div class="gv-main-head">
            {selection.kind === "commit" ? (
              <span class="gv-main-title">
                <span class="gv-commit-sha">{selection.commit.short}</span>
                <span class="gv-main-subject">{selection.commit.subject}</span>
              </span>
            ) : (
              <>
                <span class="gv-main-title" title={selection.path}>
                  {selection.path}
                </span>
                <span class="gv-seg gv-seg-sm">
                  <button
                    class={selection.mode === "head" ? "on" : ""}
                    title="工作区相对 HEAD 的全部改动"
                    disabled={openFile !== null && openFile.untracked}
                    onClick={() => store.setDiffMode("head")}
                  >
                    全部
                  </button>
                  <button
                    class={selection.mode === "index" ? "on" : ""}
                    title="索引相对 HEAD 的改动"
                    disabled={!hasIndex}
                    onClick={() => store.setDiffMode("index")}
                  >
                    已暂存
                  </button>
                  <button
                    class={selection.mode === "worktree" ? "on" : ""}
                    title="工作区相对索引的改动"
                    disabled={!hasWorktree}
                    onClick={() => store.setDiffMode("worktree")}
                  >
                    工作区
                  </button>
                </span>
                {openFile !== null && openFile.conflict !== null ? <span class="gv-chip warn">冲突</span> : null}
                <span class="gv-head-spacer" />
                {openFile === null || openFile.conflict !== null ? null : (
                  <span class="gv-main-actions">
                    <button
                      class="gv-mini"
                      disabled={store.busy || !hasWorktree}
                      onClick={() => void store.stage([selection.path])}
                    >
                      {openFile.untracked ? "跟踪文件" : "暂存文件"}
                    </button>
                    <button class="gv-mini" disabled={store.busy || !hasIndex} onClick={() => void store.unstage([selection.path])}>
                      取消暂存
                    </button>
                    <button
                      class="gv-mini danger"
                      disabled={store.busy}
                      onClick={() => {
                        // The discarded change is the one the pane shows: the
                        // worktree side alone, or both sides of the index.
                        const scope = openFile.untracked ? "untracked" : selection.mode === "worktree" ? "worktree" : "all";
                        const verb = openFile.untracked ? "删除" : "丢弃";
                        store.requestDiscard([selection.path], scope, `${verb} ${selection.path} 的改动？`);
                      }}
                    >
                      {openFile.untracked ? "删除文件" : "丢弃改动"}
                    </button>
                  </span>
                )}
                <button
                  class="gv-mini"
                  title={store.context === "full" ? "只看改动前后的几行" : "载入完整上下文（可折叠）"}
                  onClick={() => store.setContext(store.context === "full" ? "small" : "full")}
                >
                  {store.context === "full" ? "3 行上下文" : "完整上下文"}
                </button>
              </>
            )}
            <button
              class="gv-mini"
              title="关闭 diff（Esc）"
              aria-label="关闭 diff"
              onClick={() => store.clearSelection()}
            >
              ✕
            </button>
          </div>
          {selection.kind === "commit" ? <GitCommitDetail store={store} /> : null}
          {diffState.kind === "ready" && diffState.diff.truncated ? (
            <div class="gv-banner">patch 超过 1 MB，已截断；按块操作已禁用。</div>
          ) : null}
          {diffState.kind === "loading" ? (
            <p class="gv-empty pad">读取 diff…</p>
          ) : diffState.kind === "error" ? (
            <p class="gv-empty pad err">{diffState.error}</p>
          ) : diffState.kind === "ready" && diffState.diff.files.length === 0 ? (
            <p class="gv-empty pad">
              {selection.kind === "file" && selection.mode === "worktree"
                ? "工作区没有这个文件的改动，改动都在索引里。"
                : "没有差异。"}
            </p>
          ) : diffState.kind === "ready" ? (
            <GitDiffView
              files={diffState.diff.files}
              hunkActions={hunkActions}
              focus={selection.kind === "commit" ? { path: selection.file, seq: selection.focus } : null}
              onVisibleFile={selection.kind === "commit" ? followCommitFile : undefined}
            />
          ) : null}
        </section>
      )}

      {store.confirm === null ? null : (
        <div class="gv-modal-backdrop" onClick={() => store.cancelConfirm()}>
          <div class="gv-modal" onClick={(event) => event.stopPropagation()}>
            <p class="gv-modal-text">{store.confirm.message}</p>
            <div class="gv-modal-actions">
              <button class="gv-head-btn" onClick={() => store.cancelConfirm()}>
                取消
              </button>
              <button class="gv-danger" onClick={() => store.confirmPending()}>
                {store.confirm.label}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
