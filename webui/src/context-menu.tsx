// Floating menu for row actions (session rows in the sidebar, rows in the file
// tree): the caller supplies the items, the component clamps itself to the
// viewport and closes on outside click, right click or Escape.
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { JSX } from "preact";

export type ContextMenuItem = {
  label: string;
  onPick: () => void;
  /** Destructive items are drawn in the error colour. */
  danger?: boolean;
};

export function ContextMenu({
  x,
  y,
  items,
  onClose,
}: {
  /** Where the opening gesture happened, in page coordinates. */
  x: number;
  y: number;
  items: ContextMenuItem[];
  onClose: () => void;
}): JSX.Element {
  const ref = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState({ x, y });
  // The height depends on the item list, so the clamp measures the rendered box
  // instead of guessing a size.
  useLayoutEffect(() => {
    const el = ref.current;
    if (el === null) return;
    setPos({
      x: Math.min(x, Math.max(4, window.innerWidth - el.offsetWidth - 4)),
      y: Math.min(y, Math.max(4, window.innerHeight - el.offsetHeight - 4)),
    });
  }, [x, y, items.length]);

  // The row that opened the menu stops its own event's propagation, so the
  // opening gesture cannot close what it just opened.
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const close = (): void => closeRef.current();
    // Capture, and consume the key: the app aborts the running turn on Escape in
    // the bubble phase, which closing a menu must not trigger.
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      closeRef.current();
    };
    window.addEventListener("click", close);
    window.addEventListener("contextmenu", close);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("contextmenu", close);
      window.removeEventListener("keydown", onKey, true);
    };
  }, []);

  return (
    <div
      ref={ref}
      class="ctx-menu"
      style={{ left: `${pos.x}px`, top: `${pos.y}px` }}
      onClick={(e) => e.stopPropagation()}
    >
      {items.map((item) => (
        <button
          key={item.label}
          class={`ctx-menu-item${item.danger ? " danger" : ""}`}
          onClick={() => {
            // Close first: an item that opens another menu of its own would
            // otherwise be closed again by the same click.
            onClose();
            item.onPick();
          }}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}