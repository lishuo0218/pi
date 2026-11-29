// Fold state of the transcript's disclosures (tool cards, diffs, activity
// groups, thinking): a card opens on its own while it is producing something,
// and every fold shuts when the turn ends — including failed calls and cards
// the user opened by hand. Module-level (same pattern as pi-cwd.ts) so a leaf
// card reads the phase without a prop through the whole message tree.
import { createContext } from "preact";
import { useContext, useRef, useState } from "preact/hooks";
import { useSyncExternalStore } from "preact/compat";

/**
 * Provided by an expanded summary line: the cards it folded show their content
 * without a second click, because opening the line is the request to see them.
 */
export const ForceOpen = createContext(false);

/** A click on one fold. It only counts for the turn it was made in. */
type Pin = { turnEnd: number; open: boolean };

/** Turns ended since the page loaded: a card's age, in turns. */
let turnEnds = 0;
const listeners = new Set<() => void>();
/** Pins of keyed folds, kept so a remount within the same turn keeps the click. */
const pins = new Map<string, Pin>();

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/**
 * Announces that the turn is over. Every fold in the transcript shuts: the pins
 * written during the turn no longer apply to the new one, and `auto` stops
 * counting for a card that appeared before.
 */
export function endTurn(): void {
  turnEnds += 1;
  // Every pin is from the turn that just ended: drop them so the map stays small.
  pins.clear();
  for (const fn of listeners) fn();
}

/**
 * Open state of one fold. `auto` is what the card does by itself — a running
 * call, a failure — and holds only for the turn the card appeared in; once that
 * turn ends the card stays shut until the user opens it. `key` carries a click
 * across remounts, which the stream causes as content arrives.
 */
export function useFold(auto: boolean, key?: string): { open: boolean; toggle: () => void } {
  const turn = useSyncExternalStore(subscribe, () => turnEnds);
  const forced = useContext(ForceOpen);
  const mountedAt = useRef(turn).current;
  const [pin, setPin] = useState<Pin | null>(null);
  const pinned = (key === undefined ? pin : pins.get(key)) ?? null;
  const pinnedNow = pinned !== null && pinned.turnEnd === turn ? pinned.open : undefined;
  // A card remounted after its turn ended is no longer part of it, so it takes
  // `auto` again: only what is on screen when the turn ends is folded.
  const open = pinnedNow ?? (forced || (turn === mountedAt && auto));
  const toggle = (): void => {
    const next = { turnEnd: turn, open: !open };
    if (key !== undefined) pins.set(key, next);
    setPin(next);
  };
  return { open, toggle };
}
