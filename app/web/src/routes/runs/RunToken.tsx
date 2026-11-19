import { useRef, useState, type SyntheticEvent } from "react";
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
 *
 * The input is uncontrolled: what is typed lives only in the input's own value, which is read when the form is submitted and
 * emptied straight after. A controlled input would mirror the token into the page's `value` attribute on every keystroke. The
 * attributes keep password managers from offering to save it (it is a run token, not a login). The token goes to the API in a
 * header to be checked, is held in memory (lib/runToken.ts) and is never stored or shown again.
 */
export function RunToken({ token, available, pending = false }: { token: string | null; available: boolean; pending?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  // Whether anything is typed (the Unlock button waits for it), not what: the token itself is never held in state.
  const [typed, setTyped] = useState(false);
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
    const field = input.current;
    const given = field?.value.trim() ?? "";
    if (field === null || given === "") return;
    field.value = "";
    setTyped(false);
    setChecking(true);
    setMessage(null);
    const result = await checkToken(given);
    setChecking(false);
    if (result === "ok") runToken.set(given);
    else setMessage(REFUSED[result] ?? REFUSED["unreachable"] ?? null);
  };

  return (
    <form
      onSubmit={(event) => {
        void unlock(event);
      }}
      autoComplete="off"
      className="max-w-measure-15"
    >
      <label htmlFor="run-token" className="block text-15 font-medium">
        Run token
      </label>
      <div className="mt-2 flex flex-col gap-3">
        <input
          ref={input}
          id="run-token"
          type="password"
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          disabled={!available}
          aria-describedby="run-token-note"
          // Password managers (1Password, LastPass, Bitwarden, Dashlane) skip a field that carries these.
          data-1p-ignore
          data-lpignore="true"
          data-bwignore="true"
          data-form-type="other"
          onInput={(event) => {
            setTyped(event.currentTarget.value.trim() !== "");
          }}
          className="min-h-touch w-full max-w-measure-13 rounded-control border border-control bg-bg px-3 text-17 disabled:cursor-not-allowed disabled:border-transparent disabled:bg-surface disabled:text-ink-3"
        />
        <Button type="submit" className="self-start" disabled={!available || checking || !typed}>
          {checking ? "Checking" : "Unlock"}
        </Button>
      </div>
      <p id="run-token-note" role="status" className={`note-2-lines mt-2 max-w-measure-13 text-13 text-pretty ${message ? "text-alert" : "text-ink-2"}`}>
        {message ?? (available || pending ? "Held in this page’s memory only. Reloading or closing the page clears it." : "Nothing to unlock until the project Mac answers.")}
      </p>
    </form>
  );
}
