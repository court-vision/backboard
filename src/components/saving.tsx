"use client";

import { useRouter } from "next/navigation";
import { createContext, startTransition, useContext, useEffect, useMemo, useRef, useState } from "react";

import type { AskKind } from "@/lib/asks";
import { asked, countEdits, MAX_NOTE, maybeSaved, withEdit, without, wordsOf, type Edit, type Edits, type SaveAnswer } from "@/lib/saving";

import { Glyph } from "./glyph";

type Saving = {
  edits: Edits;
  busy: boolean;
  /** What came of the last Save, when there is something he has to know. */
  said: SaveAnswer | "no-answer" | null;
  change: (row: string, key: string, edit: Edit) => void;
  save: () => Promise<void>;
  /** Lets go of all that is not saved. */
  discard: () => void;
  dismiss: () => void;
};

const Context = createContext<Saving | null>(null);

function useSaving(): Saving {
  const saving = useContext(Context);
  if (!saving) throw new Error("This belongs inside Saving.");
  return saving;
}

const KEPT = "bb_unsaved";

/** What the tab kept, or null. A browser can refuse to keep anything, and then it is only here until the page is loaded again. */
function kept(): Edits | null {
  try {
    const edits: unknown = JSON.parse(sessionStorage.getItem(KEPT) ?? "null");
    return edits && typeof edits === "object" ? (edits as Edits) : null;
  } catch {
    return null;
  }
}

function keep(edits: Edits): void {
  try {
    sessionStorage.setItem(KEPT, JSON.stringify(edits));
  } catch {
    // It is still on the screen.
  }
}

/**
 * Holds what the owner has ticked and written and not saved yet, for the whole tab: he can tick a
 * step in the list of what is on him, open its row to read more, and write his note there. It also
 * outlasts a reload, since a phone may load the page again when he comes back to it.
 */
export function Saving({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const [edits, setEdits] = useState<Edits>({});
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<Saving["said"]>(null);

  // The server cannot know what the tab kept, so it comes after the first drawing.
  const read = useRef(false);
  useEffect(() => {
    if (read.current) {
      keep(edits);
      return;
    }
    read.current = true;
    const before = kept();
    if (before && countEdits(before) > 0) startTransition(() => setEdits((now) => ({ ...before, ...now })));
  }, [edits]);

  const saving = useMemo(
    (): Saving => ({
      edits,
      busy,
      said,
      change(row, key, edit) {
        setSaid(null);
        setEdits((now) => withEdit(now, row, key, edit));
      },
      async save() {
        if (busy || countEdits(edits) === 0) return;
        setBusy(true);
        setSaid(null);
        const answer = await send(edits);
        if (answer === null) {
          setEdits((now) => maybeSaved(now, edits));
          setBusy(false);
          setSaid("no-answer");
          return;
        }
        // As one transition, so his ticks stay as he left them until the rows are drawn with them.
        startTransition(() => {
          router.refresh();
          setEdits((now) => without(now, edits, answer.failed.map(({ row }) => row)));
          setSaid(answer.missed.length || answer.finished.length || answer.failed.length ? answer : null);
          setBusy(false);
        });
      },
      discard() {
        setEdits({});
        setSaid(null);
      },
      dismiss: () => setSaid(null),
    }),
    [edits, busy, said, router],
  );
  return <Context value={saving}>{children}</Context>;
}

/** Sends the edits. Null when it is not known whether they were saved. Sending them again then writes nothing twice. */
async function send(edits: Edits): Promise<SaveAnswer | null> {
  try {
    const { timeZone } = Intl.DateTimeFormat().resolvedOptions();
    const answer = await fetch("/api/save", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(asked(edits, timeZone)) });
    return answer.ok ? ((await answer.json()) as SaveAnswer) : null;
  } catch {
    return null;
  }
}

const count = (many: number, one: string) => `${many} ${one}${many === 1 ? "" : "s"}`;

/** The bar at the foot of the screen, there while something is not saved or a Save left something to say. */
export function SaveBar() {
  const { edits, busy, said, save, discard, dismiss } = useSaving();
  const steps = countEdits(edits);
  if (steps === 0 && said === null) return null;
  const rows = Object.keys(edits).length;
  return (
    <section className="save" aria-label="Your changes">
      {said && (
        <div className="save-s" role={said === "no-answer" || said.missed.length || said.failed.length ? "alert" : "status"}>
          <div className="grow">
            {said === "no-answer" ? (
              <p>Backboard did not answer, so your changes may not be saved. They are still here: press Save again.</p>
            ) : (
              <>
                {said.finished.length > 0 && (
                  <p>
                    Saved. Nothing is left on {said.finished.map((title) => `“${title}”`).join(", ")}, so {said.finished.length === 1 ? "it is" : "they are"} Done now.
                  </p>
                )}
                {said.missed.map(({ row, title, key, note }) => (
                  <p key={`${row} ${key}`}>
                    Not saved: a thread changed or removed “{wordsOf(key)}” on {title} before you saved.{note && <> Your note was: {note}</>}
                  </p>
                ))}
                {said.failed.map(({ row, why }) => (
                  <p key={row}>
                    Not saved: {row}. {why ?? "Something went wrong on Backboard’s side. Your changes are still here: press Save again."}
                  </p>
                ))}
              </>
            )}
          </div>
          <button className="btn" type="button" onClick={dismiss}>
            OK
          </button>
        </div>
      )}
      {steps > 0 && (
        <div className="save-s">
          <p className="grow" role="status">
            {count(steps, "step")} changed on {count(rows, "row")}, not saved yet
          </p>
          <button className="btn ghost" type="button" onClick={discard} disabled={busy}>
            Discard
          </button>
          <button className="btn two pri" type="button" onClick={save} aria-disabled={busy} aria-busy={busy}>
            <span className={busy ? "off" : undefined}>Save</span>
            <span className={busy ? undefined : "off"}>
              <Glyph mark="running" />
              Saving…
            </span>
          </button>
        </div>
      )}
    </section>
  );
}

type StepProps = {
  row: string;
  /** The step's key in the plan of its row (see lib/plan). */
  step: string;
  /** Whether it is ticked in the row's file. */
  done: boolean;
  /** What is written under it there. */
  under: string;
  kind: AskKind;
  /** Its words as plain text, for a reader that does not see them beside the box. */
  about: string;
  /** In the list of what is on him: smaller, under the heading of its part. */
  small?: boolean;
  /** The step as it is drawn. */
  children: React.ReactNode;
};

/**
 * One of the owner's steps with what he can do about it: tick it, or take the tick off, and write a
 * note under it. Nothing is saved until he presses Save. The same step can be on the screen twice,
 * in the list and in its row, and is then changed in both.
 */
export function StepBox({ row, step, done, under, kind, about, small = false, children }: StepProps) {
  const { edits, change, save } = useSaving();
  const [opened, setOpened] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const edit = edits[row]?.[step] ?? { was: done, done, note: "" };
  const set = (now: { done?: boolean; note?: string }) => change(row, step, { ...edit, ...now, seen: under });
  // To tick a question off without an answer is rarely what he means, so there the field is ready.
  const writes = opened || edit.note !== "" || (kind === "decide" && edit.done && !done);
  return (
    <li className={`his${small ? " small" : ""}`}>
      <input type="checkbox" checked={edit.done} aria-label={about} onChange={(event) => set({ done: event.target.checked })} />
      <div className="his-c">
        {children}
        {writes && (
          <textarea
            ref={field}
            rows={1}
            maxLength={MAX_NOTE}
            value={edit.note}
            placeholder={kind === "decide" ? "Your answer" : "A note for the thread"}
            aria-label={`Your note on: ${about}`}
            onChange={(event) => set({ note: event.target.value })}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) void save();
            }}
          />
        )}
      </div>
      {!writes && (
        <button
          className="his-n"
          type="button"
          aria-label={`Add a note: ${about}`}
          title="Add a note"
          onClick={() => {
            setOpened(true);
            requestAnimationFrame(() => field.current?.focus());
          }}
        >
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
            <path d="M3 13l.6-2.6 7.2-7.2 2 2-7.2 7.2zM9.6 4.4l2 2" />
          </svg>
          {!small && "Note"}
        </button>
      )}
    </li>
  );
}
