// The access token gate the bridge puts in front of /api/* and the streams:
// the page sends `x-pi-token`, a hand-opened URL may still use `?token=`, and
// the header is the one that decides when both are present (so a wrong header
// cannot be rescued by a right query).
import type { IncomingMessage } from "node:http";
import { describe, expect, it } from "vitest";
import { browserRequestAllowed, checkToken } from "../bridge/server.ts";

function request(headers: Record<string, string>, url = "/api/git"): IncomingMessage {
  return { headers, url } as unknown as IncomingMessage;
}

describe("checkToken", () => {
  it("allows everything when the bridge was started without a token", () => {
    expect(checkToken(request({}), undefined)).toBe(true);
  });

  it("accepts the token in the header", () => {
    expect(checkToken(request({ "x-pi-token": "abc" }), "abc")).toBe(true);
  });

  it("accepts the token in the query for a hand-opened URL", () => {
    expect(checkToken(request({}, "/api/git?token=abc"), "abc")).toBe(true);
  });

  it("prefers the header, so a right query cannot rescue a wrong header", () => {
    expect(checkToken(request({ "x-pi-token": "wrong" }, "/api/git?token=abc"), "abc")).toBe(false);
  });

  it("refuses a wrong or missing token", () => {
    expect(checkToken(request({ "x-pi-token": "abd" }), "abc")).toBe(false);
    expect(checkToken(request({}), "abc")).toBe(false);
  });
});

describe("browserRequestAllowed", () => {
  it("needs both the token and an allowed origin", () => {
    const headers = { "x-pi-token": "abc", host: "127.0.0.1:5174" };
    expect(browserRequestAllowed(request(headers), "abc")).toBe(true);
    expect(browserRequestAllowed(request({ ...headers, origin: "http://evil.example" }), "abc")).toBe(false);
    expect(browserRequestAllowed(request({ ...headers, "x-pi-token": "wrong" }), "abc")).toBe(false);
  });
});