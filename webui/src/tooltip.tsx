// The page's single tooltip layer. An element carrying `data-tip` shows that
// text on hover or focus; a view with richer content registers a card for its
// own element through `setTipProvider`. The card is portaled to the body and
// positioned fixed, so a scrolling list or an `overflow: hidden` panel cannot
// clip it, and one layer owns the delay, the placement and the hide rules.
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { createPortal, useSyncExternalStore } from "preact/compat";
import type { ComponentChildren, JSX } from "preact";

/** What the layer draws: `data-tip` text, or a card the view built itself. */
export type TipContent = { kind: "text"; text: string } | { kind: "card"; card: ComponentChildren };

/** A card a view builds for one of its own elements. */
type TipProvider = { card: () => TipContent };

/** The card on screen. Replaced, never mutated, so the layer can compare it. */
type ShownTip = { anchor: Element; content: TipContent };

/**
 * Distance between the anchor and the card. Zero on purpose: the card can be
 * entered to select its text, and any gap above a list row is another row's
 * hit area, which would show that row's card the moment the pointer crossed.
 */
const GAP = 0;
/** Space the card keeps from the viewport edge. */
const EDGE = 8;
/** Hover settles this long before the card shows, so sweeping a list does not flicker. */
const SHOW_MS = 80;
/** Grace after the pointer leaves, long enough to move from the anchor onto the card. */
const HIDE_MS = 120;

let shown: ShownTip | null = null;
let showTimer: number | undefined;
let hideTimer: number | undefined;
/** Cards of views that need more than text. */
const providers = new WeakMap<Element, TipProvider>();
const listeners = new Set<() => void>();

/**
 * The card itself. Mounted once beside the app root: the listeners are
 * delegated to the document, so an element rendered later needs no handler of
 * its own, and the one card element is reused for every anchored element.
 */
export function TooltipLayer(): JSX.Element | null {
  const tip = useSyncExternalStore(subscribe, () => shown);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  useEffect(() => {
    const onPointerOver = (event: PointerEvent): void => {
      // Null means the pointer is on the card: its own enter handler keeps the
      // card up while the reader moves onto it (to select the text).
      const anchor = resolveAnchor(event.target);
      if (anchor === null) return;
      window.clearTimeout(hideTimer);
      if (shown !== null && shown.anchor === anchor) return;
      // Another element's card would be stale at its own position, so it goes
      // now and the new one waits out the delay.
      hide();
      showTimer = window.setTimeout(() => show(anchor), SHOW_MS);
    };
    const onPointerOut = (event: PointerEvent): void => {
      const anchor = resolveAnchor(event.target);
      if (anchor === null) return;
      // `pointerout` also fires for every child left behind; only the anchor's
      // own subtree ending counts as leaving.
      const to = event.relatedTarget;
      if (to instanceof Node && anchor.contains(to)) return;
      scheduleHide();
    };
    const onFocusIn = (event: FocusEvent): void => {
      const anchor = resolveAnchor(event.target);
      // A keyboard user cannot hover, so focus shows at once.
      if (anchor !== null) show(anchor);
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape" || shown === null) return;
      // Capture, so Escape closes the card instead of also closing the panel
      // the card explained.
      event.preventDefault();
      event.stopPropagation();
      hide();
    };
    const onScroll = (event: Event): void => {
      // A card taller than the viewport scrolls its own text; that scroll is the
      // reader paging through the card, not the page moving under it.
      if (cardRef.current !== null && event.target instanceof Node && cardRef.current.contains(event.target)) return;
      hide();
    };
    const onPointerDown = (event: PointerEvent): void => {
      // A press inside the card starts a text selection, which must not close it.
      if (cardRef.current !== null && event.target instanceof Node && cardRef.current.contains(event.target)) return;
      hide();
    };

    document.addEventListener("pointerover", onPointerOver);
    document.addEventListener("pointerout", onPointerOut);
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("pointerdown", onPointerDown);
    // Capture, because a scroll inside any panel or list must move or drop the
    // card, not leave it behind at stale coordinates.
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onScroll);
    return () => {
      document.removeEventListener("pointerover", onPointerOver);
      document.removeEventListener("pointerout", onPointerOut);
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onScroll);
      hide();
    };
  }, []);

  // Measured after the card exists: its height depends on the content, so the
  // flip above the anchor cannot be decided from a guess.
  useLayoutEffect(() => {
    const card = cardRef.current;
    if (tip === null || card === null) return;
    // A row can be replaced under a pointer that never moved (a paging append,
    // a scope change): a detached anchor has no box to hang the card on.
    if (!tip.anchor.isConnected) {
      hide();
      return;
    }
    setPos(place(tip.anchor, card));
  }, [tip]);

  if (tip === null) return null;
  return createPortal(
    <div
      ref={cardRef}
      class={`tip-card${tip.content.kind === "text" ? " text" : ""}`}
      role="tooltip"
      style={{
        left: `${pos?.left ?? 0}px`,
        top: `${pos?.top ?? 0}px`,
        // Hidden for the single pre-measure render, so nothing flashes at 0,0.
        visibility: pos === null ? "hidden" : "visible",
      }}
      onPointerEnter={cancelHide}
      onPointerLeave={scheduleHide}
    >
      {tip.content.kind === "text" ? <TipText text={tip.content.text} /> : tip.content.card}
    </div>,
    document.body,
  );
}

/**
 * Give `element` a card of its own instead of `data-tip` text. The card must be
 * built from what the view already has: nothing here fetches, so a hover costs
 * no request. Call it from an effect on every render, so a redrawn element keeps
 * its open card current.
 */
export function setTipProvider(element: Element, card: () => TipContent): void {
  providers.set(element, { card });
  refresh(element);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function notify(): void {
  for (const listener of listeners) listener();
}

/** Nearest element at or above `node` that has a tooltip. */
function resolveAnchor(node: EventTarget | null): Element | null {
  if (!(node instanceof Element)) return null;
  for (let element: Element | null = node; element !== null; element = element.parentElement) {
    if (providers.has(element) || element.hasAttribute("data-tip")) return element;
  }
  return null;
}

function contentOf(anchor: Element): TipContent | null {
  const provider = providers.get(anchor);
  if (provider !== undefined) return provider.card();
  const text = anchor.getAttribute("data-tip");
  return text === null ? null : { kind: "text", text };
}

function show(anchor: Element): void {
  const content = contentOf(anchor);
  if (content === null) return;
  window.clearTimeout(showTimer);
  window.clearTimeout(hideTimer);
  shown = { anchor, content };
  notify();
}

function hide(): void {
  window.clearTimeout(showTimer);
  window.clearTimeout(hideTimer);
  if (shown === null) return;
  shown = null;
  notify();
}

function scheduleHide(): void {
  window.clearTimeout(showTimer);
  window.clearTimeout(hideTimer);
  hideTimer = window.setTimeout(hide, HIDE_MS);
}

function cancelHide(): void {
  window.clearTimeout(hideTimer);
}

/** Rebuild the open card from its provider, if it is still the open one. */
function refresh(anchor: Element): void {
  if (shown === null || shown.anchor !== anchor) return;
  const content = contentOf(anchor);
  if (content === null) return;
  shown = { anchor, content };
  notify();
}

/** Below the anchor and centred on it, above when there is no room, always on screen. */
function place(anchor: Element, card: Element): { left: number; top: number } {
  const box = anchor.getBoundingClientRect();
  const size = card.getBoundingClientRect();
  const below = box.bottom + GAP;
  const fitsBelow = below + size.height <= window.innerHeight - EDGE;
  return {
    left: clamp(box.left + box.width / 2 - size.width / 2, window.innerWidth - size.width - EDGE),
    top: clamp(fitsBelow ? below : box.top - size.height - GAP, window.innerHeight - size.height - EDGE),
  };
}

function clamp(value: number, max: number): number {
  return Math.min(Math.max(value, EDGE), Math.max(EDGE, max));
}

/** Text cards keep the line breaks the old `title` attribute carried. */
function TipText({ text }: { text: string }): JSX.Element {
  return (
    <>
      {text.split("\n").map((line, index) => (
        <span class="tip-line" key={index}>
          {line}
        </span>
      ))}
    </>
  );
}