// The button contract for divs: Enter and Space activate, and an event that came
// from a nested control does not (that control already handled its own press).
import { describe, expect, it, vi } from "vitest";
import { buttonA11y } from "../src/a11y.ts";

/** A keydown as a DOM node would deliver it. */
function keydown(key: string, fromSelf = true): KeyboardEvent {
  const self = {} as unknown as EventTarget;
  return {
    key,
    target: self,
    currentTarget: self,
    preventDefault: vi.fn(),
  } as unknown as KeyboardEvent;
}

describe("buttonA11y", () => {
  it("makes the element a focusable button", () => {
    const props = buttonA11y(() => {});
    expect({ role: props.role, tabIndex: props.tabIndex }).toEqual({ role: "button", tabIndex: 0 });
  });

  it("activates on Enter and Space, and not on other keys", () => {
    const activate = vi.fn();
    const props = buttonA11y(activate);
    props.onKeyDown(keydown("Enter"));
    props.onKeyDown(keydown(" "));
    expect(activate).toHaveBeenCalledTimes(2);
    props.onKeyDown(keydown("a"));
    props.onKeyDown(keydown("Escape"));
    expect(activate).toHaveBeenCalledTimes(2);
  });

  it("prevents the page from scrolling on Space", () => {
    const event = keydown(" ");
    buttonA11y(() => {}).onKeyDown(event);
    expect(event.preventDefault).toHaveBeenCalled();
  });

  it("ignores a key pressed in a nested control", () => {
    const activate = vi.fn();
    const nested = keydown("Enter");
    (nested as { currentTarget: EventTarget }).currentTarget = {} as unknown as EventTarget;
    buttonA11y(activate).onKeyDown(nested);
    expect(activate).not.toHaveBeenCalled();
  });
});