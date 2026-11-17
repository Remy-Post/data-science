import { useState, type SyntheticEvent } from "react";
import { checkToken } from "../../api/runs";
import { runToken } from "../../lib/runToken";
import { Button } from "../../ui";

const REFUSED: Record<string, string> = {
  wrong: "That token is wrong.",
  limited: "Too many wrong tokens. Try again in ten minutes.",
  disabled: "Runs are disabled on this server: it has no run token set.",
  unreachable: "The project Mac did not answer, so the token could not be checked.",
};

/**
 * The token field. Locked: a password input (17px, so a phone does not zoom on focus) and Unlock. Unlocked: a sentence and Lock.
 * The token goes to the API in a header to be checked, is held in memory (lib/runToken.ts) and is never stored or shown again.
 */
export function RunToken({ token, available, pending = false }: { token: string | null; available: boolean; pending?: boolean }) {
  const [value, setValue] = useState("");
  const [checking, setChecking] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  if (token !== null) {
    return (
      <div className="max-w-measure-15">
        <p className="text-15 text-ink-2">Unlocked. The token stays in this page’s memory until you lock it, reload or close the page.</p>
        <div className="mt-4">
          <Button
            onClick={() => {
              runToken.clear();
            }}
          >
            Lock
          </Button>
        </div>
      </div>
    );
  }

  const unlock = async (event: SyntheticEvent) => {
    event.preventDefault();
    const typed = value.trim();
    if (typed === "") return;
    setChecking(true);
    setMessage(null);
    const result = await checkToken(typed);
    setChecking(false);
    if (result === "ok") {
      runToken.set(typed);
      setValue("");
    } else {
      setMessage(REFUSED[result] ?? REFUSED["unreachable"] ?? null);
    }
  };

  return (
    <form
      onSubmit={(event) => {
        void unlock(event);
      }}
      className="max-w-measure-15"
    >
      <label htmlFor="run-token" className="block text-15 font-medium">
        Run token
      </label>
      <div className="mt-2 flex flex-col gap-3">
        <input
          id="run-token"
          type="password"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          value={value}
          disabled={!available}
          aria-describedby="run-token-note"
          onChange={(event) => {
            setValue(event.target.value);
          }}
          className="min-h-touch w-full max-w-measure-13 rounded-control border border-control bg-bg px-3 text-17 disabled:cursor-not-allowed disabled:border-transparent disabled:bg-surface disabled:text-ink-3"
        />
        <Button type="submit" className="self-start" disabled={!available || checking || value.trim() === ""}>
          {checking ? "Checking" : "Unlock"}
        </Button>
      </div>
      <p id="run-token-note" role="status" className={`mt-2 max-w-measure-13 text-13 text-pretty ${message ? "text-alert" : "text-ink-2"}`}>
        {message ?? (available || pending ? "Held in this page’s memory only. Reloading or closing the page clears it." : "Runs are unavailable, so there is nothing to unlock.")}
      </p>
    </form>
  );
}
