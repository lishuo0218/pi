// Width cap of the message stream column. The settings popover drags a slider
// and the width is remembered across sessions. Module-level (same pattern as
// sidebar-width.ts) so the settings row and the layout both read one value.
const STORAGE_KEY = "pi-web-stream-width";
const DEFAULT_WIDTH = 1100;
/** Below this a diff row stops fitting; above it a line is past reading comfort. */
export const MIN_STREAM_WIDTH = 760;
export const MAX_STREAM_WIDTH = 1600;
/** Slider granularity, so the stored values stay round numbers. */
export const STREAM_WIDTH_STEP = 20;

const listeners = new Set<() => void>();
let width = load();

/**
 * Keep a width inside the slider's range. The window is not consulted: the
 * stylesheet already caps the column at 94% of the area it sits in, and clamping
 * to the current window would rewrite a stored width from a smaller screen.
 */
function clamp(px: number): number {
  return Math.round(Math.min(Math.max(px, MIN_STREAM_WIDTH), MAX_STREAM_WIDTH));
}

/** Stored width, clamped; the default when nothing was stored yet. */
function load(): number {
  const raw = localStorage.getItem(STORAGE_KEY);
  const px = raw === null ? Number.NaN : Number(raw);
  return Number.isFinite(px) ? clamp(px) : DEFAULT_WIDTH;
}

/** Stream column width in CSS pixels. */
export function getStreamWidth(): number {
  return width;
}

/** Resize the stream column; the stored value follows on save. */
export function setStreamWidth(px: number): void {
  const next = clamp(px);
  if (next === width) return;
  width = next;
  for (const fn of listeners) fn();
}

/** Persist the current width, so the next visit opens at the same size. */
export function saveStreamWidth(): void {
  localStorage.setItem(STORAGE_KEY, String(width));
}

/** Subscribe to width changes; returns an unsubscribe function. */
export function onStreamWidthChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}