// Local-origin gate for the browser-facing endpoints. The bridge can run an
// agent with full local access, so a page from anywhere on the internet must
// not reach it: a WS upgrade carries no CORS preflight, and 127.0.0.1 is
// reachable from any page the browser loads.
export type OriginDecision = { allowed: true } | { allowed: false; reason: string };

/** Host names that mean "this machine" for a page the bridge serves. */
const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** `host[:port]` without the scheme's default port, so both forms compare equal. */
function hostKey(host: string, scheme: string): string {
  const lower = host.toLowerCase();
  const port = scheme === "https:" ? ":443" : ":80";
  return lower.endsWith(port) ? lower.slice(0, -port.length) : lower;
}

/**
 * Accept a request whose `Origin` names a local page or the host the request
 * was addressed to, and any request without one (a non-browser client such as
 * curl or a test has no origin to forge).
 *
 * The same-host case is what makes a LAN address work: the page is served from
 * `http://192.168.x.x:5173` and Vite proxies to the bridge, which sees that
 * origin with its own `Host`. Loopback stays allowed on any port because the dev
 * setup serves the page from Vite on 5173 and proxies to the bridge on 5174.
 */
export function checkOrigin(origin: string | undefined, host?: string): OriginDecision {
  if (origin === undefined || origin === "") return { allowed: true };
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return { allowed: false, reason: "origin 无法解析" };
  }
  // "null" (sandboxed iframe, file://) and non-http schemes never name a page
  // this bridge serves.
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { allowed: false, reason: "origin 协议不受支持" };
  }
  if (LOCAL_HOSTS.has(url.hostname)) return { allowed: true };
  if (host !== undefined && host !== "" && hostKey(url.host, url.protocol) === hostKey(host, url.protocol)) {
    return { allowed: true };
  }
  return { allowed: false, reason: "只允许本机页面连接" };
}