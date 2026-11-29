// The local-origin gate: no Origin from a non-browser client is fine, loopback
// pages are fine, a LAN page is fine when it is the host the request reached,
// and anything else is refused with the reason the UI shows.
import { describe, expect, it } from "vitest";
import { checkOrigin } from "../bridge/origin.ts";

describe("checkOrigin", () => {
  it("allows a request without an Origin", () => {
    expect(checkOrigin(undefined)).toEqual({ allowed: true });
    expect(checkOrigin("")).toEqual({ allowed: true });
  });

  it("allows a loopback page on any port", () => {
    expect(checkOrigin("http://127.0.0.1:5173")).toEqual({ allowed: true });
    expect(checkOrigin("http://localhost:5174")).toEqual({ allowed: true });
    expect(checkOrigin("http://[::1]:5173")).toEqual({ allowed: true });
  });

  it("allows a page served from the host the request reached", () => {
    // A LAN page: the browser sends its own address as Origin and Host.
    expect(checkOrigin("http://192.168.1.20:5173", "192.168.1.20:5173")).toEqual({ allowed: true });
    // The default port is implied on both sides.
    expect(checkOrigin("http://192.168.1.20", "192.168.1.20:80")).toEqual({ allowed: true });
  });

  it("refuses another host even when the request is local", () => {
    expect(checkOrigin("http://evil.example", "127.0.0.1:5174")).toEqual({
      allowed: false,
      reason: "只允许本机页面连接",
    });
    // A different port on another host is a different page, not the same one.
    expect(checkOrigin("https://192.168.1.20:443", "192.168.1.20:5173").allowed).toBe(false);
  });

  it("refuses an opaque or unparsable origin", () => {
    expect(checkOrigin("null").allowed).toBe(false);
    expect(checkOrigin("file:///tmp/x").allowed).toBe(false);
  });
});