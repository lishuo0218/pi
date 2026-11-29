// Running `git` for the Git view. Arguments are always argv (never a shell),
// output is capped so a pathological diff cannot exhaust the bridge, and every
// failure mode (missing binary, timeout, non-zero exit) comes back as a value
// instead of a rejection so callers can turn it into a user-visible error.
import { spawn, type ChildProcess } from "node:child_process";
import type { GitErrorCode } from "./types.ts";

/** Read output cap, matching the file preview endpoint's 1 MB budget. */
export const OUTPUT_CAP = 1_000_000;
export const LOCAL_TIMEOUT_MS = 30_000;
/** Network commands (fetch/pull/push) can legitimately take longer. */
export const NETWORK_TIMEOUT_MS = 120_000;

export type GitRun = {
  code: number | null;
  stdout: string;
  stderr: string;
  truncated: boolean;
  timedOut: boolean;
  spawnError: string | null;
};

export type GitRunOptions = {
  timeoutMs?: number;
  /** Text written to the child's stdin, then EOF (patch input). */
  input?: string;
};

/**
 * Kill git and everything it spawned. A timeout that only kills the direct child
 * leaves `git-remote-https` or `ssh` in the background, still holding a network
 * connection and a credential helper. POSIX children get their own process group
 * (see `detached` below) so the group can be signalled; Windows has no such
 * group here, so its `taskkill /T` walks the tree.
 */
function killTree(child: ChildProcess): void {
  const pid = child.pid;
  if (pid === undefined) return;
  if (process.platform === "win32") {
    spawn("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    return;
  }
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    child.kill("SIGKILL");
  }
}

/**
 * Run git in `cwd`. Environment is fixed so the bridge can never block on a
 * credential or editor prompt: network commands fail fast instead of hanging.
 */
export function runGit(cwd: string, args: string[], options: GitRunOptions = {}): Promise<GitRun> {
  return new Promise((resolve) => {
    const child = spawn(
      "git",
      // GIT_OPTIONAL_LOCKS=0: status-derived reads run while pi may be writing,
      // and no read here needs to take the index lock.
      ["--no-pager", "-c", "core.quotepath=false", ...args],
      {
        cwd,
        env: {
          ...process.env,
          GIT_TERMINAL_PROMPT: "0",
          GIT_OPTIONAL_LOCKS: "0",
          GIT_EDITOR: "true",
          GIT_MERGE_AUTOEDIT: "no",
        },
        windowsHide: true,
        // Own process group on POSIX, so a timeout can kill the helpers git ran.
        detached: process.platform !== "win32",
      },
    );
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let size = 0;
    let truncated = false;
    // One byte budget across both streams; extra output is drained and dropped.
    const collect = (target: Buffer[]) => (chunk: Buffer): void => {
      const room = OUTPUT_CAP - size;
      if (room <= 0) {
        truncated = true;
        return;
      }
      if (chunk.length > room) {
        truncated = true;
        target.push(chunk.subarray(0, room));
        size = OUTPUT_CAP;
        return;
      }
      target.push(chunk);
      size += chunk.length;
    };
    const text = (chunks: Buffer[]): string => Buffer.concat(chunks).toString("utf-8");
    let settled = false;
    const finish = (result: GitRun): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      killTree(child);
      finish({
        code: null,
        stdout: text(stdout),
        stderr: text(stderr),
        truncated,
        timedOut: true,
        spawnError: null,
      });
    }, options.timeoutMs ?? LOCAL_TIMEOUT_MS);
    child.stdout.on("data", collect(stdout));
    child.stderr.on("data", collect(stderr));
    child.on("error", (error: Error) => {
      finish({
        code: null,
        stdout: text(stdout),
        stderr: text(stderr),
        truncated,
        timedOut: false,
        spawnError: error.message,
      });
    });
    child.on("close", (code: number | null) => {
      finish({ code, stdout: text(stdout), stderr: text(stderr), truncated, timedOut: false, spawnError: null });
    });
    // Always close stdin: a command that decides to read it (an editor, a
    // credential helper) must see EOF rather than wait for the bridge.
    child.stdin.on("error", () => {
      // The child may exit before consuming the patch; that is reported by
      // the exit code, not by this stream.
    });
    child.stdin.end(options.input ?? "");
  });
}

/** True when git ran and exited 0. */
export function succeeded(run: GitRun): boolean {
  return run.spawnError === null && !run.timedOut && run.code === 0;
}

/**
 * The line that explains a failed command. git writes the cause on a `fatal:` or
 * `error:` line, after progress chatter such as the `From <remote>` header of a
 * failed pull, so that line wins over the first one. Among several, the first is
 * the specific one: an unreachable path leads with "'<path>' does not appear to
 * be a git repository" and only then adds the generic read failure.
 */
export function errorText(run: GitRun, label: string): string {
  if (run.spawnError) return `cannot run git: ${run.spawnError}`;
  if (run.timedOut) return `${label} timed out`;
  const lines = run.stderr
    .split("\n")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  const cause = lines.find((line) => /^(fatal|error)\b/i.test(line) || /^(致命错误|错误)[:：]/.test(line));
  return cause ?? lines[0] ?? `${label} failed (exit ${run.code ?? "?"})`;
}

/** Classify a failure so the page can offer a next step instead of a dead end. */
export function errorCode(run: GitRun): GitErrorCode {
  if (run.spawnError) return "git-missing";
  if (run.timedOut) return "timeout";
  if (/index\.lock/i.test(run.stderr)) return "index-locked";
  return "failed";
}