// @vitest-environment jsdom
// The stream column's width knob: the stored value is clamped into the slider's
// range (the stylesheet does the window-dependent capping), subscribers hear
// only real changes, and saving writes the value the next visit loads back.
import { describe, expect, it } from "vitest";
import {
  getStreamWidth,
  MAX_STREAM_WIDTH,
  MIN_STREAM_WIDTH,
  onStreamWidthChange,
  saveStreamWidth,
  setStreamWidth,
} from "../src/stream-width.ts";

const STORAGE_KEY = "pi-web-stream-width";

describe("stream width", () => {
  it("clamps a set width into the slider's range", () => {
    setStreamWidth(MAX_STREAM_WIDTH + 2_000);
    expect(getStreamWidth()).toBe(MAX_STREAM_WIDTH);
    setStreamWidth(MIN_STREAM_WIDTH - 500);
    expect(getStreamWidth()).toBe(MIN_STREAM_WIDTH);
  });

  it("notifies subscribers only when the width actually changes", () => {
    setStreamWidth(1_000);
    let calls = 0;
    const stop = onStreamWidthChange(() => {
      calls += 1;
    });
    setStreamWidth(1_000);
    expect(calls).toBe(0);
    setStreamWidth(1_040);
    expect(calls).toBe(1);
    stop();
    setStreamWidth(1_080);
    expect(calls).toBe(1);
  });

  it("saves the width it last reported", () => {
    setStreamWidth(1_240);
    saveStreamWidth();
    expect(localStorage.getItem(STORAGE_KEY)).toBe("1240");
  });
});