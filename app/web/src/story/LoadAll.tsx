import { createContext, useContext, useEffect, useState, type ReactNode } from "react";

/**
 * Whether every figure and every payload of the story loads now, near the screen or not. It turns on, for good, at the first Tab key anywhere
 * on the page (a keyboard reader must find every figure and every "View as table" button in their place as Tab reaches it, not a
 * placeholder with nothing to focus), when focus enters the story (a link to a chapter, a skip link, a click into the page), and when
 * the page is about to print (a printed page has no scrolling to wait for).
 */
const LoadAllContext = createContext(false);

export function LoadAllProvider({ children }: { children: ReactNode }) {
  const [all, setAll] = useState(false);
  useEffect(() => {
    const now = () => {
      setAll(true);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Tab") now();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("beforeprint", now);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("beforeprint", now);
    };
  }, []);
  return (
    <LoadAllContext.Provider value={all}>
      {/* focusin, in React's name: it bubbles from anything focusable inside the story. */}
      <div
        onFocus={() => {
          setAll(true);
        }}
      >
        {children}
      </div>
    </LoadAllContext.Provider>
  );
}

/** True once everything should load. */
export const useLoadAll = (): boolean => useContext(LoadAllContext);
