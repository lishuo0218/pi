// Layout preference of the Git diff pane: side-by-side or unified. Kept apart
// from the edit-card preference (diff-layout.ts) because a patch pane wants a
// different default than a small preview; persisted so it survives a reload.
export type DiffLayout = "split" | "unified";

const STORAGE_KEY = "pi-web-git-diff-layout";

let current: DiffLayout = readLayout();
const listeners = new Set<() => void>();

function readLayout(): DiffLayout {
  try {
    return localStorage.getItem(STORAGE_KEY) === "unified" ? "unified" : "split";
  } catch {
    return "split";
  }
}

/** Current pane layout. */
export function getGitDiffLayout(): DiffLayout {
  return current;
}

/** Switch the pane layout and notify every open pane. */
export function setGitDiffLayout(layout: DiffLayout): void {
  if (layout === current) return;
  current = layout;
  try {
    localStorage.setItem(STORAGE_KEY, layout);
  } catch {
    // Persistence is best-effort; the choice still applies for this page.
  }
  for (const fn of listeners) fn();
}

/** Subscribe to layout changes; returns an unsubscribe function. */
export function onGitDiffLayoutChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}