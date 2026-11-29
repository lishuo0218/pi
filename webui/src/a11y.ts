// The ARIA and keyboard contract for a div that behaves like a button: role,
// tab stop and Enter/Space activation, which a native <button> gives for free.
// Card bars are divs because their content (links, buttons, selects) cannot
// legally live inside a <button>, so the contract is added by hand here.
export type ButtonA11yProps = {
  role: "button";
  tabIndex: number;
  onKeyDown: (event: KeyboardEvent) => void;
};

/** Props that make an element activatable from the keyboard like a button. */
export function buttonA11y(activate: () => void): ButtonA11yProps {
  return {
    role: "button",
    tabIndex: 0,
    onKeyDown: (event) => {
      // A nested control keeps its own Enter and Space: those events still
      // bubble here after the inner button handled them.
      if (event.target !== event.currentTarget) return;
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      activate();
    },
  };
}