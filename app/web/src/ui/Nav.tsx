import { Link, NavLink } from "react-router";
import { BreakMark } from "./BreakMark";
import { ThemeToggle } from "./ThemeToggle";

const LINKS = [
  { to: "/", label: "Story", end: true },
  { to: "/live", label: "Live", end: false },
  { to: "/health", label: "Data", end: false },
] as const;

/** The slim top bar on every width: wordmark, Story, Live, Data, theme toggle; every target at least 44 by 44 px. It fits at 360 px with no menu. */
export function Nav() {
  return (
    <header className="border-b border-hair">
      <nav aria-label="Main" className="gutters">
        <div className="mx-auto flex max-w-plate items-center justify-between">
          {/* At 360px and below the mark stands alone (the word stays, hidden, as the link's name) so nothing touches "Story". */}
          <Link to="/" className="inline-flex min-h-touch min-w-touch items-center gap-2 font-serif text-20 font-semibold no-underline">
            <BreakMark />
            <span className="max-[360px]:sr-only">Earnings</span>
          </Link>
          {/* The toggle's padding is pulled back so its icon (at 360 px) or word ends flush with the plate's right edge. */}
          <div className="-mr-3 flex items-center md:-mr-2">
            <ul className="flex items-center">
              {LINKS.map((l) => (
                <li key={l.to}>
                  <NavLink
                    to={l.to}
                    end={l.end}
                    className="inline-flex min-h-touch min-w-touch items-center justify-center px-2 text-15 font-medium text-ink-2 no-underline transition-colors hover:text-ink aria-[current=page]:text-ink aria-[current=page]:underline aria-[current=page]:decoration-ink aria-[current=page]:decoration-2 aria-[current=page]:underline-offset-8"
                  >
                    {l.label}
                  </NavLink>
                </li>
              ))}
            </ul>
            <ThemeToggle />
          </div>
        </div>
      </nav>
    </header>
  );
}
