"use client";

import { useRouter } from "next/navigation";
import { startTransition, useRef, useState } from "react";

import { Glyph } from "./glyph";
import { ViewFields } from "./searching";

type Press = "start" | "waive" | "stop" | "check";

const PROBLEMS: Record<string, string> = {
  "no-token": "Nothing was done: BACKBOARD_GITHUB_TOKEN is not set on the server, so GitHub cannot be read.",
  unread: "GitHub could not be read for every step. The steps it could not read are unchanged.",
  limit: "GitHub takes no more requests for now, so some steps are unchanged. Backboard reads the ones that are not done again by itself.",
  "bad-token":
    "GitHub turned the token away (401), so nothing was read. It has expired or was revoked: make a new one and set BACKBOARD_GITHUB_TOKEN.",
  forbidden:
    "GitHub refused a read (403), so some steps are unchanged. The token lacks access the chain needs: a classic token needs the repo and workflow scopes.",
  gone: "Nothing was done: this row has no chain.",
  "no-answer": "Backboard did not answer, so it is not known whether that press went through. Look at where the chain stands before you press again.",
};

/**
 * How long the buttons keep their places after a start, in milliseconds. Stop comes to stand where
 * the pressed one was, often within half a second, and the second tap of a double tap must not land on it.
 */
const HOLD_MS = 1_000;

type Props = {
  row: string;
  /** Which buttons the chain has as it stands. */
  can: Record<Press, boolean>;
  /** Whether the chain is held up or tells him to hold off, so that starting it is not the thing to do now. */
  notNow: boolean;
  finished: boolean;
  /** What went wrong with a press that loaded the page again, if anything. */
  problem?: string;
};

/**
 * The buttons of a merge chain, and what went wrong with the last press.
 *
 * A press reads GitHub and may merge before the server answers, which takes seconds. So the button
 * says at once that it is at work, the press is sent from the page, and the chain is drawn again in
 * place. While the answer is on its way the chain is drawn as it moves (./live), so Stop is there as
 * soon as the start is written. Before the page's code has loaded, the form posts by itself.
 */
export function ChainButtons({ row, can, notNow, finished, problem }: Props) {
  const router = useRouter();
  /** The presses at work: sent, and what came of them not drawn yet. Each has a number, since a button can be pressed again before its first press is answered. */
  const [working, setWorking] = useState<{ press: Press; id: number }[]>([]);
  const last = useRef(0);
  /** The start that holds the buttons in place, and which buttons there were. */
  const [held, setHeld] = useState<{ press: Press; can: Props["can"] } | null>(null);
  const [wrong, setWrong] = useState(problem);

  const busy = (press: Press) => held?.press === press || working.some((one) => one.press === press);

  async function send(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const button = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
    const press = (button?.value ?? "check") as Press;
    const starts = press === "start" || press === "waive";
    if (busy(press) || (starts && held)) return;
    const body = new FormData(event.currentTarget);
    body.set("do", press);
    const id = ++last.current;
    setWrong(undefined);
    forgetProblem();
    // A stop takes the place of a start that is still on its way, and the other way round.
    setWorking((all) => [...all.filter((one) => one.press === "check" || press === "check"), { press, id }]);
    if (starts) {
      setHeld({ press, can });
      setTimeout(() => setHeld(null), HOLD_MS);
    }
    const said = await ask(body);
    const settle = () => {
      // The answer to an earlier press must not wipe out what the last one ran into, such as a Stop that got no answer.
      if (id === last.current) setWrong(said);
      setWorking((all) => all.filter((one) => one.id !== id));
    };
    // With no answer there may be no way to the server at all, and a page that cannot be read again
    // would be replaced by the browser's own error. ./live draws it once the server is back.
    if (said === "no-answer") return settle();
    // As one transition, so the button is at work until the chain is drawn as the press left it.
    startTransition(() => {
      router.refresh();
      settle();
    });
  }

  const shown = held?.can ?? can;
  return (
    <>
      {Object.values(shown).some(Boolean) && (
        <form className="acts" method="post" action="/api/chain" onSubmit={send}>
          <input type="hidden" name="row" value={row} />
          <ViewFields />
          {shown.start && <Button press="start" busy={busy("start")} main={!notNow} label="Merge chain" at="Starting…" />}
          {shown.stop && <Button press="stop" busy={busy("stop")} label="Stop" at="Stopping…" />}
          {shown.waive && <Button press="waive" busy={busy("waive")} label="Skip reviews and merge" at="Starting…" />}
          {shown.check && <Button press="check" busy={busy("check")} label={finished ? "Read details" : "Check again"} at={finished ? "Reading…" : "Checking…"} />}
        </form>
      )}
      {wrong && PROBLEMS[wrong] && <p className="note" role="alert">{PROBLEMS[wrong]}</p>}
    </>
  );
}

/** Takes the problem of a press that loaded the page again out of the address, so a reload does not bring it back. */
function forgetProblem() {
  const url = new URL(window.location.href);
  if (!url.searchParams.has("chain")) return;
  url.searchParams.delete("chain");
  window.history.replaceState(null, "", url);
}

/** Sends a press. Gives what went wrong, by its name in PROBLEMS, or nothing. */
async function ask(body: FormData): Promise<string | undefined> {
  try {
    const answer = await fetch("/api/chain", { method: "POST", body, headers: { accept: "application/json" } });
    if (answer.status === 401) return undefined; // drawing the page again leads to the sign-in
    if (!answer.ok) return "no-answer";
    return ((await answer.json()) as { problem?: string }).problem;
  } catch {
    return "no-answer";
  }
}

/** A button that says when it is at work. It keeps the width of the longer of its two labels, so nothing beside it moves. */
function Button({ press, busy, main = false, label, at }: { press: Press; busy: boolean; main?: boolean; label: string; at: string }) {
  return (
    // Not `disabled`: that would take the focus from it, and a phone would grey it out as if it had refused.
    <button className={`btn two${main ? " pri" : ""}`} type="submit" name="do" value={press} aria-disabled={busy} aria-busy={busy}>
      <span className={busy ? "off" : undefined}>{label}</span>
      <span className={busy ? undefined : "off"}>
        <Glyph mark="running" />
        {at}
      </span>
    </button>
  );
}
