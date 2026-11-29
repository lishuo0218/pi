// @vitest-environment jsdom
// Turn folds: whatever a turn left open — a failure, a card the user opened by
// hand — shuts when the turn ends, and the next click opens it again.
import { h } from "preact";
import { render } from "preact";
import { afterEach, describe, expect, it } from "vitest";
import { endTurn, useFold } from "../src/turn-fold.ts";

let container: HTMLDivElement | null = null;

function Fold({ id, auto }: { id?: string; auto: boolean }): h.JSX.Element {
  const { open, toggle } = useFold(auto, id);
  return h("button", { class: "fold", "aria-expanded": open, onClick: toggle }, open ? "open" : "shut");
}

function mount(auto: boolean, id?: string): HTMLDivElement {
  container = document.createElement("div");
  document.body.append(container);
  render(h(Fold, { auto, id }), container);
  return container;
}

/** Let effects run: the fold subscribes to turn ends after its first render. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 20));

const expanded = (): string | null => document.querySelector(".fold")?.getAttribute("aria-expanded") ?? null;

const click = (): void => {
  (document.querySelector(".fold") as HTMLElement).click();
};

afterEach(() => {
  container?.remove();
  container = null;
});

describe("useFold", () => {
  it("opens on its own while its call runs and shuts when the turn ends", async () => {
    mount(true);
    await settle();
    expect(expanded()).toBe("true");
    endTurn();
    await settle();
    expect(expanded()).toBe("false");
  });

  it("keeps an auto-closed card shut through the turn's end", async () => {
    mount(false);
    await settle();
    expect(expanded()).toBe("false");
    endTurn();
    await settle();
    expect(expanded()).toBe("false");
  });

  it("lets a click open a card after the turn ended, and shuts it at the next end", async () => {
    mount(true);
    await settle();
    endTurn();
    await settle();
    expect(expanded()).toBe("false");
    click();
    await settle();
    expect(expanded()).toBe("true");
    endTurn();
    await settle();
    expect(expanded()).toBe("false");
  });

  it("carries a keyed click across a remount within the same turn", async () => {
    mount(false, "call-1");
    await settle();
    click();
    await settle();
    expect(expanded()).toBe("true");
    // The stream rebuilds rows while content arrives; the click must survive it.
    container?.remove();
    mount(false, "call-1");
    await settle();
    expect(expanded()).toBe("true");
    endTurn();
    await settle();
    expect(expanded()).toBe("false");
  });
});
