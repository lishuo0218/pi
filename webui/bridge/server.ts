// Bridge server: HTTP static hosting + WebSocket JSONL pass-through to the
// pi runtime the browser is attached to. Bound to 127.0.0.1 by design (PRD:
// 安全). Each session gets its own pi runtime (see runtimes.ts), so switching
// sessions does not abort a run in another session.
// M4: auto-restart (with backoff), optional access token, single-active-tab
// takeover, export_html served over HTTP.
import http from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { watch } from "node:fs";
import { dirname, basename, resolve as resolvePath } from "node:path";
import { WebSocketServer, WebSocket } from "ws";
import { readPiVersion, type ProtocolRecord } from "./pi-process.ts";
import { RuntimePool, type Runtime } from "./runtimes.ts";
import { broadcast, wireClient, type LifecycleRecord } from "./ws-bridge.ts";
import { sessionsDirFor, listAllSessions, listSessionsIn, type SessionGroup } from "./sessions.ts";
import { serveStatic } from "./static-server.ts";
import { handleEditPreview, readJsonBody } from "./edit-preview.ts";
import { handleListDir } from "./list-dir.ts";
import { handleFilePreview } from "./file-preview.ts";
import { handleFileOps } from "./file-ops.ts";
import { handleGit } from "./git/index.ts";
import { handleGitDraftStream } from "./git/draft.ts";
import { handleGitEvents } from "./git/events.ts";
import { checkOrigin } from "./origin.ts";

export type BridgeOptions = {
  port: number;
  host: string;
  piPath: string;
  cwd: string;
  staticRoot: string | null;
  piExtraArgs?: string[];
  /** Auto-restart the attached runtime after an abnormal exit (default true). */
  autoRestart?: boolean;
  /** Optional access token; when set, /ws requires ?token=<t>. */
  token?: string;
  /** Custom session directory (pi --session-dir); enables listing those sessions. */
  sessionDir?: string;
};

export type BridgeHandle = {
  port: number;
  piVersion: string;
  stop: () => void;
};

/**
 * POST endpoints that act on the local working directory on behalf of the page
 * (cwd-scoped, token-gated). /api/git also runs write commands: every path,
 * ref and branch name it accepts is validated in git/validate.ts.
 */
function localPosts(piPath: string): Record<string, (body: unknown, cwd: string) => Promise<unknown>> {
  return {
    "/api/edit-preview": handleEditPreview,
    "/api/list-dir": handleListDir,
    "/api/file-preview": handleFilePreview,
    // The file tree's writes: create, rename, recycle-bin delete and reveal.
    "/api/file-ops": handleFileOps,
    // The commit-message draft spawns this same pi executable, one-shot.
    "/api/git": (body, cwd) => handleGit(body, cwd, piPath),
  };
}

/**
 * Streaming endpoints: they own the response for as long as it lives, so they
 * are NOT awaited. /api/git/events pushes repository changes as SSE.
 */
const LOCAL_STREAMS: Record<string, (request: IncomingMessage, response: ServerResponse, cwd: string) => void> = {
  "/api/git/events": handleGitEvents,
};

/** Whether the request carries the configured token (header, or `?token=`). */
export function checkToken(request: IncomingMessage, token: string | undefined): boolean {
  if (!token) return true;
  // The header is what the page sends; the query form stays for a hand-opened
  // URL (the WebSocket has no other channel). A header keeps the token out of
  // request logs and Referer headers.
  const url = new URL(request.url ?? "/", "http://x");
  const given = Buffer.from(headerOf(request, "x-pi-token") ?? url.searchParams.get("token") ?? "");
  const expected = Buffer.from(token);
  // Constant-time compare: the token gates full agent access on this machine.
  return given.length === expected.length && given.equals(expected);
}

/** Header of an incoming request as a plain string (repeated headers dropped). */
function headerOf(request: IncomingMessage, name: string): string | undefined {
  const value = request.headers[name];
  return typeof value === "string" ? value : undefined;
}

/**
 * Gate for anything a browser can reach. The token is optional, so the Origin
 * check is what stops a page on the internet from driving this agent: without
 * it any site could open ws://127.0.0.1:<port>/ws, take over the active tab and
 * run tools in the local working directory.
 */
/** Token and Origin gate shared by every browser-facing endpoint and /ws. */
export function browserRequestAllowed(request: IncomingMessage, token: string | undefined): boolean {
  return (
    checkToken(request, token) &&
    checkOrigin(headerOf(request, "origin"), headerOf(request, "host")).allowed
  );
}

export function startBridge(opts: BridgeOptions): Promise<BridgeHandle> {
  return new Promise((resolve, reject) => {
    const posts = localPosts(opts.piPath);
    const server = http.createServer((req, res) => {
      const url = (req.url ?? "/").split("?")[0] ?? "/";
      // The AI draft owns the response for as long as the model writes, so it is
      // not awaited like a POST reply. It takes no fields: the attached
      // session's working directory chooses the repository.
      if (url === "/api/git/draft" && req.method === "POST") {
        if (!browserRequestAllowed(req, opts.token)) {
          res.writeHead(403, { "content-type": "application/json; charset=utf-8" });
          res.end(JSON.stringify({ error: "forbidden" }));
          return;
        }
        handleGitDraftStream(req, res, pool.attached?.cwd ?? opts.cwd, opts.piPath);
        return;
      }
      const localPost = posts[url];
      const localStream = LOCAL_STREAMS[url];
      if (localStream !== undefined && req.method === "GET") {
        if (!browserRequestAllowed(req, opts.token)) {
          res.writeHead(403, { "content-type": "application/json; charset=utf-8" });
          res.end(JSON.stringify({ error: "forbidden" }));
          return;
        }
        localStream(req, res, pool.attached?.cwd ?? opts.cwd);
        return;
      }
      if (localPost && req.method === "POST") {
        // Token- and origin-gated like /ws when configured: both endpoints
        // read local files on behalf of the page.
        if (!browserRequestAllowed(req, opts.token)) {
          res.writeHead(403, { "content-type": "application/json; charset=utf-8" });
          res.end(JSON.stringify({ error: "forbidden" }));
          return;
        }
        readJsonBody(req, 1024 * 1024)
          .then((body) => localPost(body, pool.attached?.cwd ?? opts.cwd))
          .then(
            (result) => {
              res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
              res.end(JSON.stringify(result));
            },
            (error: unknown) => {
              res.writeHead(error instanceof Error && error.message === "body too large" ? 413 : 400, {
                "content-type": "application/json; charset=utf-8",
              });
              res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
            },
          );
        return;
      }
      // A miss under /api must not fall through to the SPA shell: the page reads
      // every reply as JSON, and `index.html` would fail as a parse error far
      // from the actual cause (a typo or a route the bridge never had).
      if (url === "/api" || url.startsWith("/api/")) {
        res.writeHead(404, { "content-type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ error: "no such api endpoint" }));
        return;
      }
      const exportMatch = /^\/export\/([0-9a-f-]{8,64})$/i.exec(url);
      if (exportMatch) {
        const filePath = exportMatch[1] ? servedExports.get(exportMatch[1]) : undefined;
        if (!filePath) {
          res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
          res.end("export not found (expired or unknown)");
          return;
        }
        readFile(filePath)
          .then((body) => {
            res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
            res.end(body);
          })
          .catch(() => {
            res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
            res.end("export file unreadable");
          });
        return;
      }
      if (!opts.staticRoot) {
        res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
        res.end("static root not configured (run npm run build first)");
        return;
      }
      serveStatic(opts.staticRoot, url).then(
        ({ status, body, type, cache, csp }) => {
          const headers: Record<string, string> = {};
          if (type) headers["content-type"] = type;
          if (cache) headers["cache-control"] = cache;
          if (csp) headers["content-security-policy"] = csp;
          res.writeHead(status, headers);
          res.end(body ?? "");
        },
        (error: unknown) => {
          res.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
          res.end(String(error));
        },
      );
    });

    const wss = new WebSocketServer({
      server,
      path: "/ws",
      // Trust boundary: one browser message can carry a prompt plus base64
      // image attachments. 32 MiB is far above any real prompt and far below
      // an unbounded frame, so a runaway client cannot buffer the bridge out.
      maxPayload: 32 * 1024 * 1024,
      // Trust boundary: token (optional) and Origin (local pages only).
      verifyClient: (info, cb) => {
        const origin = checkOrigin(
          typeof info.req.headers.origin === "string" ? info.req.headers.origin : undefined,
          typeof info.req.headers.host === "string" ? info.req.headers.host : undefined,
        );
        if (!origin.allowed) {
          cb(false, 403, origin.reason);
          return;
        }
        if (!checkToken(info.req, opts.token)) {
          cb(false, 401, "forbidden");
          return;
        }
        cb(true);
      },
    });

    let lastExitCode: number | null = null;
    let lastExitSignal: string | null = null;
    let stopping = false;
    /** Initial runtime still starting: report it as started, not as exited. */
    let booting = true;
    let piVersion = "";
    const autoRestart = opts.autoRestart ?? true;

    /** Sessions root: --session-dir when given, else pi's per-cwd parent dir. */
    const sessionsRoot = (): string => {
      const cwd = pool.attached?.cwd ?? opts.cwd;
      return opts.sessionDir ?? dirname(sessionsDirFor(cwd));
    };

    /**
     * Sidebar session groups. pi writes sessions flat into a custom
     * --session-dir (no per-cwd subdirectory), so that case is one group.
     */
    const listGroups = async (): Promise<(SessionGroup & { current: boolean })[]> => {
      const cwd = pool.attached?.cwd ?? opts.cwd;
      if (opts.sessionDir) {
        const root = opts.sessionDir;
        return [
          {
            name: basename(root) || root,
            cwd,
            mtime: 0,
            sessions: await listSessionsIn(root),
            current: true,
          },
        ];
      }
      const groups = await listAllSessions(dirname(sessionsDirFor(cwd)));
      return groups.map((g) => ({ ...g, current: g.cwd === cwd }));
    };

    const currentLifecycle = (): LifecycleRecord => {
      const runtime = pool.attached;
      const alive = runtime !== null || booting;
      return {
        type: alive ? "pi_started" : "pi_exited",
        ...(alive ? {} : { code: lastExitCode, signal: lastExitSignal }),
        // Protocol-match hint for the frontend (PRD: 协议回退); empty when the
        // version probe failed.
        piVersion,
        // Working directory of the attached runtime; the UI defaults its
        // new-session dialog to it.
        cwd: runtime?.cwd ?? opts.cwd,
        ...(runtime?.sessionPath ? { sessionPath: runtime.sessionPath } : {}),
      };
    };

    // export_html interception: pi writes the HTML file locally; the bridge
    // serves it over HTTP so the browser can open it in a new tab. A waiter
    // times out: pi can die or ignore the command, and a leaked callback would
    // hold its socket response open forever.
    const EXPORT_TIMEOUT_MS = 60_000;
    type ExportWaiter = {
      resolve: (response: ProtocolRecord) => void;
      timer: ReturnType<typeof setTimeout>;
    };
    const exportWaiters = new Map<string, ExportWaiter>();
    const servedExports = new Map<string, string>();

    /** Live runtimes with their run state, for the sidebar run badges. */
    const broadcastRuntimes = (): void => {
      broadcast(wss, { type: "bridge_notice", notice: "runtimes", runtimes: pool.list() });
    };

    const onRecord = (runtime: Runtime, record: ProtocolRecord) => {
      // Background runtimes keep being read (pi applies stdout backpressure)
      // but their records belong to a session the browser is not showing; it
      // rebuilds from get_state/get_messages when it attaches again.
      if (runtime !== pool.attached) return;
      const id = record.id;
      if (typeof id === "string") {
        const waiter = exportWaiters.get(id);
        if (waiter) {
          exportWaiters.delete(id);
          clearTimeout(waiter.timer);
          waiter.resolve(record);
        }
      }
      broadcast(wss, record);
    };

    let restartAttempts = 0;
    let attachedSince = 0;

    const pool = new RuntimePool({
      piPath: opts.piPath,
      cwd: opts.cwd,
      extraArgs: opts.piExtraArgs,
      onRecord,
      onChange: broadcastRuntimes,
      onExit: (runtime, wasAttached, code, signal) => {
        lastExitCode = code;
        lastExitSignal = signal;
        if (!wasAttached) {
          // A background runtime died: its run is gone, but the session file
          // is intact and attaching again starts a fresh process. No restart
          // loop for a session nobody is looking at.
          return;
        }
        broadcast(wss, { type: "pi_exited", code, signal });
        // Auto-restart after an abnormal exit unless the bridge is shutting
        // down (PRD M4: 崩溃自动重启). A code of 0 on orderly stdin close is
        // also restarted: pi exits 0 when killed via taskkill too, and the UI
        // treats a dead pi the same either way. A stable run (>60s) resets the
        // backoff; rapid crash loops escalate to at most 30s instead of
        // hammering a broken pi path once a second.
        if (autoRestart && !stopping) {
          if (attachedSince > 0 && Date.now() - attachedSince > 60_000) restartAttempts = 0;
          restartAttempts++;
          const delay = Math.min(1000 * 2 ** (restartAttempts - 1), 30_000);
          setTimeout(() => {
            if (stopping) return;
            void pool.reopen().then(
              () => {
                attachedSince = Date.now();
                broadcast(wss, currentLifecycle());
              },
              (error: unknown) => {
                broadcast(wss, {
                  type: "pi_error",
                  message: error instanceof Error ? error.message : String(error),
                });
              },
            );
          }, delay);
        }
      },
      onError: (runtime, error) => {
        if (runtime !== pool.attached) return;
        broadcast(wss, { type: "pi_error", message: error.message });
      },
    });

    const respond = (ws: WebSocket, payload: ProtocolRecord): void => {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(payload));
    };

    // pi writes the session file lazily (on first message, not at session
    // creation), so the sidebar list would miss a brand-new empty session.
    // Watch the sessions root and nudge clients to reload their list when
    // anything on disk changes; also covers sessions created by other pi
    // instances. Debounced: a chat turn touches the file several times.
    // The root itself does not depend on the attached runtime (it is pi's
    // sessions directory, or the custom --session-dir).
    const watchRoot = resolvePath(sessionsRoot());
    let dirtyTimer: ReturnType<typeof setTimeout> | null = null;
    const sessionsWatcher = watch(watchRoot, { recursive: true }, () => {
      if (dirtyTimer) return;
      dirtyTimer = setTimeout(() => {
        dirtyTimer = null;
        broadcast(wss, { type: "bridge_notice", notice: "sessions_dirty" });
      }, 500);
    });
    sessionsWatcher.on("error", () => {
      // Best-effort only (e.g. root missing); listing still works on demand.
      sessionsWatcher.close();
    });

    /** Forward export_html to pi, then serve the written file at /export/<id>. */
    const handleExport = (requestId: unknown, ws: WebSocket): void => {
      const exportId = randomUUID();
      const fail = (error: string): void => {
        respond(ws, {
          type: "response",
          command: "export_html",
          success: false,
          id: requestId ?? null,
          error,
        });
      };
      const timer = setTimeout(() => {
        if (!exportWaiters.delete(exportId)) return;
        fail("export timed out");
      }, EXPORT_TIMEOUT_MS);
      exportWaiters.set(exportId, {
        timer,
        resolve: (record) => {
          const resp = record as { success?: boolean; data?: { path?: string }; error?: string };
          if (!resp.success || typeof resp.data?.path !== "string") {
            fail(resp.error ?? "export failed");
            return;
          }
          servedExports.set(exportId, resp.data.path);
          while (servedExports.size > 5) {
            const first = servedExports.keys().next().value;
            if (first === undefined) break;
            servedExports.delete(first);
          }
          respond(ws, {
            type: "response",
            command: "export_html",
            success: true,
            id: requestId ?? null,
            data: { url: `/export/${exportId}` },
          });
        },
      });
      if (!pool.send({ type: "export_html", id: exportId })) {
        const waiter = exportWaiters.get(exportId);
        if (waiter) clearTimeout(waiter.timer);
        exportWaiters.delete(exportId);
        fail("pi process is not running");
      }
    };

    // Single-active-tab takeover (PRD M4 decision): the newest WS forwards
    // commands; older tabs are downgraded to read-only spectators. When the
    // active tab closes, control returns to the oldest remaining tab.
    let activeWs: WebSocket | null = null;
    const clients = new Set<WebSocket>();

    const restartPi = (): void => {
      broadcast(wss, { type: "bridge_notice", notice: "pi_restarting" });
      void pool.restart().then(
        () => {
          attachedSince = Date.now();
          broadcast(wss, currentLifecycle());
        },
        (error: unknown) => {
          broadcast(wss, {
            type: "pi_error",
            message: error instanceof Error ? error.message : String(error),
          });
        },
      );
    };

    wss.on("connection", (ws) => {
      clients.add(ws);
      if (activeWs && activeWs.readyState === WebSocket.OPEN) {
        activeWs.send(JSON.stringify({ type: "bridge_notice", notice: "taken_over" }));
      }
      activeWs = ws;
      wireClient(ws, {
        send: (record) => pool.send(record),
        lifecycle: currentLifecycle,
        // Evaluated per command: cwd changes when another session is attached.
        sessionsRoot,
        listGroups,
        attach: (sessionPath) =>
          pool.attach(sessionPath).then((runtime) => {
            // The attached runtime's cwd changed: refresh the lifecycle record
            // so the UI's new-session dialog follows it.
            broadcast(wss, currentLifecycle());
            return { sessionPath: runtime.sessionPath };
          }),
        newSession: (cwd) =>
          pool.create(cwd ?? pool.attached?.cwd ?? opts.cwd).then((runtime) => {
            broadcast(wss, currentLifecycle());
            return { cwd: runtime.cwd };
          }),
        stopSession: (sessionPath) =>
          pool.stopSession(sessionPath).then(() => {
            broadcast(wss, currentLifecycle());
          }),
        pendingRecords: () => pool.pendingRecords(),
        isActive: () => ws === activeWs,
        restartPi,
        handleExport,
      });
      ws.on("close", () => {
        clients.delete(ws);
        if (ws !== activeWs) return;
        activeWs = null;
        for (const client of clients) {
          if (client.readyState === WebSocket.OPEN) {
            activeWs = client;
            client.send(JSON.stringify({ type: "bridge_notice", notice: "active" }));
            break;
          }
        }
      });
    });

    server.on("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "EADDRINUSE") {
        reject(new Error(`端口 ${opts.port} 已被占用。用 --port 指定其他端口。`));
      } else {
        reject(error);
      }
    });

    server.listen(opts.port, opts.host, () => {
      readPiVersion(opts.piPath).then((version) => {
        piVersion = version;
        resolve({
          port: opts.port,
          piVersion,
          stop: () => {
            stopping = true;
            for (const waiter of exportWaiters.values()) clearTimeout(waiter.timer);
            exportWaiters.clear();
            pool.stopAll();
            sessionsWatcher.close();
            wss.close();
            server.close();
          },
        });
      });
      pool.start().then(
        () => {
          booting = false;
          attachedSince = Date.now();
          broadcast(wss, currentLifecycle());
        },
        (error: unknown) => {
          booting = false;
          // No live runtime: tell the UI (it offers a restart) and then why.
          broadcast(wss, currentLifecycle());
          broadcast(wss, {
            type: "pi_error",
            message: error instanceof Error ? error.message : String(error),
          });
        },
      );
    });
  });
}