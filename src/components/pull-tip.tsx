"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { anchorOf, placeTip, type Box } from "@/from-frontend/lib/tooltip";
import type { PullCard } from "@/lib/pull-card";

import { LocalTime } from "./local-time";
import { Ci, Lines, Reviews, some } from "./pull-facts";
import { LOOK_TONE } from "./tone";

/** How long the pointer rests on a link before its card shows, and the same when one was up a moment ago: as the tooltip has it (from-frontend). */
const REST_MS = 400;
const NEXT_MS = 90;
const WARM_MS = 300;
/** The server is asked this soon, so that the answer is mostly there by the time the card shows, and a pointer passing over a doc's links asks nothing. */
const ASK_MS = 90;
/** How much longer a card waits for its answer before it shows without one. */
const PATIENCE_MS = 400;

type Said = PullCard | { problem: string };

async function ask(name: string): Promise<Said> {
  try {
    const response = await fetch(`/api/pull?pr=${encodeURIComponent(name)}`);
    return (await response.json()) as Said;
  } catch {
    return { problem: "Backboard did not answer." };
  }
}

/** Cuts the description by the lines a card is too tall for its window, so that the facts under it all show. */
function fit(card: HTMLElement) {
  const words = card.querySelector<HTMLElement>(".pull-s");
  if (!words) return;
  words.style.display = "";
  words.style.webkitLineClamp = "none";
  const over = card.scrollHeight - card.clientHeight;
  if (over <= 0) return;
  const lines = Math.floor((words.clientHeight - over) / parseFloat(getComputedStyle(words).lineHeight));
  if (lines < 1) words.style.display = "none";
  else words.style.webkitLineClamp = String(lines);
}

type Tip = {
  name: string;
  /** null until the server has answered. */
  said: Said | null;
  anchor: Box;
  /** The addresses the reader is at and would go to. A card does not name the row of either. */
  near: string[];
};

/** One stay of the pointer on a link. */
type Stay = { link: HTMLElement; said: Said | null; due: boolean; shown: boolean; over: boolean; timers: number[] };

/**
 * The card over a link to a pull request, one for the whole page: what the pull request does, where
 * it stands, its checks, its reviews and its size. Any element with the pull request's name in
 * `data-pull` gets one ("owner/repo#123"): a link in a doc, a step of a merge chain, a bar of its
 * graph. It behaves as the tooltip does, which shows a plain `title` (from-frontend): it is for the
 * eye alone, a touch shows none, and a press, a key or a scroll puts it away.
 *
 * What was read once is shown at once the next time, and is read again meanwhile.
 */
export function PullTip() {
  const [tip, setTip] = useState<Tip | null>(null);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // What was last said of each pull request, and which ask it answered.
    const kept = new Map<string, { said: Said; ask: number }>();
    let asks = 0;
    let stay: Stay | null = null;
    let at = { x: 0, y: 0 };
    let shownUntil = -Infinity;

    const show = (one: Stay) => {
      if (!one.link.isConnected) return end(one);
      one.shown = true;
      const { href } = one.link as HTMLAnchorElement;
      setTip({ name: one.link.dataset.pull!, said: one.said, anchor: anchorOf(one.link.getBoundingClientRect(), at), near: [window.location.href, href] });
    };

    const end = (one: Stay) => {
      if (one.over) return;
      one.over = true;
      one.timers.forEach((timer) => window.clearTimeout(timer));
      if (one.shown) shownUntil = performance.now();
      setTip(null);
    };
    const dismiss = () => stay && end(stay);

    const begin = (link: HTMLElement, warm: boolean): Stay => {
      const name = link.dataset.pull!;
      const one: Stay = { link, said: kept.get(name)?.said ?? null, due: false, shown: false, over: false, timers: [] };
      const after = (ms: number, then: () => void) => one.timers.push(window.setTimeout(then, ms));
      const rest = warm ? NEXT_MS : REST_MS;
      after(rest, () => {
        one.due = true;
        if (one.said) show(one);
        else after(PATIENCE_MS, () => !one.shown && show(one));
      });
      after(ASK_MS, async () => {
        const mine = ++asks;
        const said = await ask(name);
        // A later stay on the same link asked again and was answered first: this one is old by now.
        if ((kept.get(name)?.ask ?? 0) > mine) return;
        // An answer that went wrong is not kept, and does not take the place of a good one.
        if (!("problem" in said)) kept.set(name, { said, ask: mine });
        else if (one.said) return;
        one.said = said;
        if (one.due && !one.over) show(one);
      });
      return one;
    };

    const onPointer = (e: PointerEvent) => {
      if (e.buttons !== 0) return; // a press or a drag passing over: nothing is being read
      at = { x: e.clientX, y: e.clientY };
      const link = e.pointerType !== "touch" && e.target instanceof Element ? e.target.closest<HTMLElement>("[data-pull]") : null;
      if (link === (stay?.link ?? null)) return;
      dismiss();
      stay = link && begin(link, performance.now() - shownUntil < WARM_MS);
    };
    const onLeave = () => {
      dismiss();
      stay = null;
    };
    const onKey = (e: KeyboardEvent) => {
      if (!["Meta", "Shift", "Control", "Alt"].includes(e.key)) dismiss();
    };
    const onScroll = (e: Event) => {
      if (stay && e.target instanceof Node && e.target.contains(stay.link)) dismiss();
    };

    const page = document.documentElement;
    const passive = { capture: true, passive: true };
    document.addEventListener("pointerover", onPointer, passive);
    document.addEventListener("pointermove", onPointer, passive);
    document.addEventListener("pointerdown", dismiss, passive);
    document.addEventListener("keydown", onKey, passive);
    document.addEventListener("scroll", onScroll, passive);
    page.addEventListener("pointerleave", onLeave);
    window.addEventListener("blur", dismiss);
    window.addEventListener("resize", dismiss);
    return () => {
      document.removeEventListener("pointerover", onPointer, passive);
      document.removeEventListener("pointermove", onPointer, passive);
      document.removeEventListener("pointerdown", dismiss, passive);
      document.removeEventListener("keydown", onKey, passive);
      document.removeEventListener("scroll", onScroll, passive);
      page.removeEventListener("pointerleave", onLeave);
      window.removeEventListener("blur", dismiss);
      window.removeEventListener("resize", dismiss);
      dismiss();
    };
  }, []);

  useLayoutEffect(() => {
    if (!tip || !box.current) return;
    fit(box.current);
    const { left, top } = placeTip(tip.anchor, box.current.getBoundingClientRect(), { width: window.innerWidth, height: window.innerHeight });
    box.current.style.left = `${left}px`;
    box.current.style.top = `${top}px`;
  }, [tip]);

  return tip ? (
    <div ref={box} aria-hidden className="tip pull">
      <Card {...tip} />
    </div>
  ) : null;
}

function Card({ name, said, near }: Tip) {
  const card = said && !("problem" in said) ? said : null;
  const cut = name.indexOf("/") + 1;
  return (
    <>
      <p className="pull-h">
        <span className="mono">
          <span className="mu">{name.slice(0, cut)}</span>
          {name.slice(cut)}
        </span>
        {card && <span className={`chip ${LOOK_TONE[card.look]}`}>{card.word}</span>}
      </p>
      {card ? <About card={card} near={near} /> : <p className="mu">{said && "problem" in said ? said.problem : "Reading it from GitHub…"}</p>}
    </>
  );
}

function About({ card: { title, summary, why, facts, row }, near }: { card: PullCard; near: string[] }) {
  // On the row itself, and on a link to it, its name says nothing new.
  const elsewhere = row && !near.some((url) => URL.canParse(url) && new URL(url).pathname === `/r/${encodeURIComponent(row.id)}`);
  return (
    <>
      {title && <p className="pull-t">{title}</p>}
      {summary && <p className="pull-s">{summary}</p>}
      {why && <p className="pull-w c-failed">{why}</p>}
      {(facts || elsewhere) && (
        <dl className="checks">
          {facts && (
            <>
              <dt>CI</dt>
              <dd className="ci">
                <Ci checks={facts.ci} brief />
              </dd>
              <dt>Reviews</dt>
              <dd>
                <Reviews reviewers={facts.reviewers} brief />
              </dd>
              <dt>Size</dt>
              <dd>
                <Lines added={facts.additions} removed={facts.deletions} /> in {some(facts.files, "file")}, {some(facts.commits, "commit")}
              </dd>
              {facts.openedAt && (
                <>
                  <dt>Opened</dt>
                  <dd>
                    <LocalTime iso={facts.openedAt} />
                    {facts.author && <> by {facts.author}</>}
                  </dd>
                </>
              )}
              {facts.mergedAt && (
                <>
                  <dt>Merged</dt>
                  <dd>
                    <LocalTime iso={facts.mergedAt} />
                  </dd>
                </>
              )}
            </>
          )}
          {elsewhere && (
            <>
              <dt>Row</dt>
              <dd>{row.title}</dd>
            </>
          )}
        </dl>
      )}
    </>
  );
}
