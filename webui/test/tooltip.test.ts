// @vitest-environment jsdom
// The page's tooltip layer: which element a pointer resolves to, where the card
// lands and when it flips, what keeps it up, and how it goes away again.
import { h, render } from "preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setTipProvider, TooltipLayer } from "../src/tooltip.tsx";

let container: HTMLDivElement | null = null;

/** Let Preact render and the layer's timers run. */
const settle = (ms = 20): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Preact defers effects past a frame; mount is not hoverable before they run. */
const MOUNT_MS = 60;

const card = (): HTMLElement | null => document.querySelector<HTMLElement>(".tip-card");

/** The open card, for the steps that already asserted one is up. */
function tipCard(): HTMLElement {
  const shown = card();
  if (shown === null) throw new Error("no tooltip card is open");
  return shown;
}

/** Mount under the layer, then wait for its effect to install the listeners. */
async function mount(child: h.JSX.Element): Promise<void> {
  container = document.createElement("div");
  document.body.append(container);
  render(h("div", {}, child, h(TooltipLayer, {})), container);
  await settle(MOUNT_MS);
}

/** Mount the layer alone, for anchors the test builds itself. */
async function mountLayer(): Promise<HTMLDivElement> {
  container = document.createElement("div");
  document.body.append(container);
  render(h(TooltipLayer, {}), container);
  await settle(MOUNT_MS);
  return container;
}

const button = (): Element => document.body.querySelector("button") as Element;

function pointer(type: "pointerover" | "pointerout", target: Element, related: Element | null = null): void {
  target.dispatchEvent(new MouseEvent(type, { bubbles: true, relatedTarget: related }));
}

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top } as DOMRect;
}

/** jsdom measures nothing, so placement gets a box per element. */
function stubRects(anchor: DOMRect, box: DOMRect): void {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    return this.classList.contains("tip-card") ? box : anchor;
  });
}

afterEach(() => {
  if (container !== null) render(null, container);
  container = null;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("TooltipLayer", () => {
  it("shows the `data-tip` text once the hover settles, one line per newline", async () => {
    await mount(h("button", { "data-tip": "第一行\n第二行" }, "按钮"));

    pointer("pointerover", button());
    await settle();
    expect(card()).toBeNull();

    await settle(100);
    expect(card()?.getAttribute("role")).toBe("tooltip");
    expect([...tipCard().querySelectorAll(".tip-line")].map((line) => line.textContent)).toEqual(["第一行", "第二行"]);
  });

  it("shows nothing for an element without a tooltip", async () => {
    await mount(h("button", {}, "按钮"));

    pointer("pointerover", button());
    await settle(120);
    expect(card()).toBeNull();
  });

  it("keeps the card up while the pointer moves onto it", async () => {
    await mount(h("button", { "data-tip": "说明" }, "按钮"));
    pointer("pointerover", button());
    await settle(120);
    const shown = card() as HTMLElement;

    pointer("pointerout", button(), shown);
    shown.dispatchEvent(new MouseEvent("pointerenter"));
    await settle(200);
    expect(card()).toBe(shown);

    shown.dispatchEvent(new MouseEvent("pointerleave"));
    await settle(200);
    expect(card()).toBeNull();
  });

  it("goes away on Escape without letting the key through", async () => {
    await mount(h("button", { "data-tip": "说明" }, "按钮"));
    pointer("pointerover", button());
    await settle(120);

    const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    document.dispatchEvent(escape);
    expect(escape.defaultPrevented).toBe(true);
    await settle();
    expect(card()).toBeNull();
  });

  it("goes away when the page scrolls", async () => {
    await mount(h("button", { "data-tip": "说明" }, "按钮"));
    pointer("pointerover", button());
    await settle(120);

    window.dispatchEvent(new Event("scroll"));
    await settle();
    expect(card()).toBeNull();
  });

  it("keeps the card up while its own text scrolls", async () => {
    await mount(h("button", { "data-tip": "说明" }, "按钮"));
    pointer("pointerover", button());
    await settle(120);
    const shown = tipCard();

    shown.dispatchEvent(new Event("scroll"));
    await settle();
    expect(card()).toBe(shown);
  });

  it("shows on keyboard focus without waiting", async () => {
    await mount(h("button", { "data-tip": "说明" }, "按钮"));

    button().dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    expect(card()).toBeNull(); // still only scheduled; Preact renders next tick
    await settle();
    expect(card()?.textContent).toBe("说明");
  });

  it("places the card below the anchor, centred on it", async () => {
    await mount(h("button", { "data-tip": "说明" }, "按钮"));
    stubRects(rect(100, 100, 40, 20), rect(0, 0, 200, 60));

    pointer("pointerover", button());
    await settle(120);
    const shown = card() as HTMLElement;
    expect({ left: shown.style.left, top: shown.style.top }).toEqual({ left: "20px", top: "120px" });
  });

  it("flips above the anchor when the viewport has no room below", async () => {
    await mount(h("button", { "data-tip": "说明" }, "按钮"));
    // jsdom's viewport is 768px tall: an anchor at 700 leaves 48px under it.
    stubRects(rect(100, 700, 40, 20), rect(0, 0, 200, 120));

    pointer("pointerover", button());
    await settle(120);
    expect((card() as HTMLElement).style.top).toBe("580px");
  });

  it("keeps the card inside the viewport on narrow anchors", async () => {
    await mount(h("button", { "data-tip": "说明" }, "按钮"));
    stubRects(rect(0, 100, 20, 20), rect(0, 0, 200, 60));

    pointer("pointerover", button());
    await settle(120);
    expect((card() as HTMLElement).style.left).toBe("8px");
  });

  it("renders a registered card and repaints it when the provider changes", async () => {
    const host = await mountLayer();
    const anchor = document.createElement("div");
    host.append(anchor);

    setTipProvider(anchor, () => ({ kind: "card", card: h("span", { class: "probe" }, "A") }));
    pointer("pointerover", anchor);
    await settle(120);
    expect(card()?.querySelector(".probe")?.textContent).toBe("A");

    setTipProvider(anchor, () => ({ kind: "card", card: h("span", { class: "probe" }, "B") }));
    await settle();
    expect(card()?.querySelector(".probe")?.textContent).toBe("B");
  });
});
