// @vitest-environment jsdom
// The folding body: nothing is rendered while shut, a closing body stays
// mounted long enough for its animation, and shutting it does not walk the
// body's subtree again (a large folder used to re-render every row).
import { h } from "preact";
import { render } from "preact";
import { afterEach, describe, expect, it } from "vitest";
import { Collapse } from "../src/collapse.tsx";

let container: HTMLDivElement | null = null;
let renders = 0;

function Probe(): h.JSX.Element {
  renders += 1;
  return h("span", { class: "probe" }, "probe");
}

function Host({ open }: { open: boolean }): h.JSX.Element {
  return h(Collapse, { open, children: h(Probe, {}) });
}

function mount(open: boolean): HTMLDivElement {
  container = document.createElement("div");
  document.body.append(container);
  render(h(Host, { open }), container);
  return container;
}

/** Let effects and the shut animation's timers run. */
const settle = (ms = 20): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

afterEach(() => {
  if (container !== null) render(null, container);
  container = null;
  document.body.innerHTML = "";
  renders = 0;
});

describe("Collapse", () => {
  it("renders no body while shut", async () => {
    const el = mount(false);
    await settle();
    expect(el.querySelector(".probe")).toBeNull();
    expect(renders).toBe(0);
  });

  it("keeps a closing body mounted until the shut animation ends", async () => {
    const el = mount(true);
    await settle();
    expect(el.querySelector(".probe")).not.toBeNull();
    render(h(Host, { open: false }), el);
    await settle();
    expect(el.querySelector(".probe")).not.toBeNull();
    await settle(200);
    expect(el.querySelector(".probe")).toBeNull();
  });

  it("does not re-render the body just to shut it", async () => {
    const el = mount(true);
    await settle();
    const opened = renders;
    render(h(Host, { open: false }), el);
    expect(renders).toBe(opened);
    await settle(200);
  });
});