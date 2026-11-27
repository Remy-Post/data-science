import { useState } from "react";
import { nextPreference, useThemePreference, type ThemePreference } from "../lib/theme";

const LABEL: Record<ThemePreference, string> = { system: "System", light: "Light", dark: "Dark" };

/** One icon per state, each a different shape: a monitor (system), a sun (light), a moon (dark). */
export function ThemeIcon({ preference }: { preference: ThemePreference }) {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden className="size-icon" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
      {preference === "system" && (
        <>
          <rect x="3" y="4" width="18" height="12" rx="1" />
          <path d="M9 20h6M12 16v4" />
        </>
      )}
      {preference === "light" && (
        <>
          <circle cx="12" cy="12" r="4" />
          <path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M5.6 18.4 7 17M17 7l1.4-1.4" />
        </>
      )}
      {preference === "dark" && <path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z" />}
    </svg>
  );
}

type ThemeToggleProps = {
  /** Controlled use (the styleguide shows each state). By default the toggle reads and writes the stored choice. */
  value?: ThemePreference;
  onChange?: (next: ThemePreference) => void;
  /** Always show the word next to the icon (the nav shows it from the md breakpoint up; at 360 px it is icon only). */
  labelled?: boolean;
};

/**
 * System, light or dark: one 44 px button that steps through the three; its icon is the current state and its
 * accessible name says so ("Theme: System"). The choice is stored locally.
 */
export function ThemeToggle({ value, onChange, labelled = false }: ThemeToggleProps) {
  const [stored, setStored] = useThemePreference();
  const [announce, setAnnounce] = useState("");
  const preference = value ?? stored;

  return (
    <>
      <button
        type="button"
        title={`Theme: ${LABEL[preference]}. Select to change.`}
        className="inline-flex min-h-touch min-w-touch cursor-pointer items-center justify-center gap-2 rounded-control px-2 text-15 font-medium transition-colors hover:bg-surface active:bg-hair"
        onClick={() => {
          const next = nextPreference(preference);
          (onChange ?? setStored)(next);
          setAnnounce(`Theme set to ${LABEL[next]}`);
        }}
      >
        <ThemeIcon preference={preference} />
        <span className="sr-only">Theme: {LABEL[preference]}</span>
        <span aria-hidden className={labelled ? "inline" : "hidden md:inline"}>
          {LABEL[preference]}
        </span>
      </button>
      <span role="status" className="sr-only">
        {announce}
      </span>
    </>
  );
}
