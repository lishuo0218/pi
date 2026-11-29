// The optional access token the bridge was started with (--token). The page is
// opened as /?token=<t>, so the URL it was loaded from is where the token comes
// from; every request the page makes back to the bridge carries it, because the
// bridge gates /ws, /api/* and both streams once a token is configured.

/** The token this page was opened with, or null when the bridge has none. */
function pageToken(): string | null {
  // Tests run the page modules without a DOM; no location means no token.
  if (typeof location === "undefined") return null;
  const value = new URLSearchParams(location.search).get("token");
  return value === null || value === "" ? null : value;
}

/** Headers that authenticate a fetch to the bridge; empty without a token. */
export function tokenHeaders(): Record<string, string> {
  const token = pageToken();
  return token === null ? {} : { "x-pi-token": token };
}

/** Query suffix for the WebSocket URL, which cannot carry a header by itself. */
export function tokenQuery(): string {
  const token = pageToken();
  return token === null ? "" : `?token=${encodeURIComponent(token)}`;
}