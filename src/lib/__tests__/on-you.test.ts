import { describe, expect, test } from "bun:test";

import { readAsk } from "../asks";
import type { Chain, Step } from "../chain";
import { chainAsks, countOnYou, heldUp, onYouList } from "../on-you";
import type { TreeRow } from "../store";
import type { Wait } from "../waits";

const NOW = Date.parse("2026-12-25T12:00:00Z");
const at = (hours: number) => new Date(NOW + hours * 3_600_000).toISOString();

const row = (id: string, asks: string[] = [], input: Partial<TreeRow> = {}) =>
  ({ id, title: id, depth: 0, status: "In progress", onYou: asks.map((text) => ({ key: `0 ${text}`, text, under: "" })), createdAt: at(-1), updatedAt: at(-1), ...input }) as TreeRow;

const step = (state: Step["state"], input: Partial<Step> = {}) =>
  ({ key: "api", repo: "acme/api", pr: 1, after: [], waits: [], state, checks: [], note: null, mergeSha: null, checkedAt: at(-1), ...input }) as Step;
const chain = (steps: Step[], input: Partial<Chain> = {}): Chain => ({ rowId: "work", startedAt: null, startedBy: null, waivedAt: null, steps, waits: [], ...input });
const until = (from: string): Wait => ({ rowId: "work", key: "hold", position: 1, after: [], why: "The games are on.", from, chain: null, chainDoneAt: null, event: null, eventAt: null });

const READY = chain([step("ready")]);
const WAITING = chain([step("ready", { waits: ["hold"] })], { waits: [until(at(2))] });

/** The parts that have something in them, as "part: row (what it asks)". A chain to start is a +. */
const shape = (list: ReturnType<typeof onYouList>) =>
  list.parts.filter((part) => part.count > 0).map((part) => `${part.name}: ${part.entries.map((entry) => `${entry.row.id} (${[...(entry.chain ? ["+"] : []), ...entry.held, ...entry.steps.map((step) => readAsk(step.text).words)].join(" | ")})`).join(", ")}`);

describe("what a step asks for", () => {
  test("its first word says it, in any case, and is not part of what it says", () => {
    expect(readAsk("Press: set the token on the host")).toEqual({ kind: "press", words: "set the token on the host" });
    expect(readAsk("decide:  A or B?")).toEqual({ kind: "decide", words: "A or B?" });
    expect(readAsk("TRY: the new list on a phone")).toEqual({ kind: "try", words: "the new list on a phone" });
    for (const bold of ["**Press:** the button", "**Press**: the button", "__press:__ the button"]) expect(readAsk(bold)).toEqual({ kind: "press", words: "the button" });
  });

  test("nothing is guessed from a step that does not start with one", () => {
    for (const line of ["Try the new list", "Try it live: open the list", "Press the button", "Decide:", "To decide: A or B", "Trying: it"]) {
      expect(readAsk(line)).toEqual({ kind: null, words: line });
    }
  });
});

describe("whether a merge chain is the owner's to start", () => {
  const asks = (one: Chain | undefined, status = "In review", now = NOW) => chainAsks({ status }, one, now);

  test("now, when it would go through as things stand", () => {
    expect(asks(READY)).toBe("now");
    expect(asks(undefined)).toBeNull();
  });

  test("not yet, while a check says no or has not answered, or GitHub was not read", () => {
    const failed = { check: "ci", label: "CI", state: "failed" as const, note: "failed: build" };
    expect(asks(chain([step("blocked", { checks: [failed] })]))).toBe("not yet");
    expect(asks(chain([step("waiting", { checks: [{ ...failed, state: "waiting" }] })]))).toBe("not yet");
    expect(asks(chain([step("pending", { checkedAt: null })]))).toBe("not yet");
  });

  test("not yet, while a wait says to hold off, and now once its time has come", () => {
    expect(asks(WAITING)).toBe("not yet");
    expect(asks(WAITING, "In review", NOW + 3 * 3_600_000)).toBe("now");
  });

  test("never once it is started or done, or while its row is for later", () => {
    expect(asks({ ...READY, startedAt: at(-1) })).toBeNull();
    expect(asks(chain([step("done")]))).toBeNull();
    expect(asks(READY, "Later")).toBeNull();
  });
});

describe("what holds up a merge chain", () => {
  const running = (state: Step["state"], note: string | null = null) => heldUp(chain([step(state, { note }), step("pending", { key: "web", pr: 2 })], { startedAt: at(-1) }));

  test("is a line for each step someone has to act on, once the chain is started", () => {
    expect(running("blocked", "CI: failed")).toEqual(["Merge chain: acme/api#1 is blocked. CI: failed"]);
    expect(running("failed", "Deploy: failed")).toEqual(["Merge chain: acme/api#1 failed. Deploy: failed"]);
    expect(running("stuck", "Deploy: not heard of")[0]).toStartWith("Merge chain: acme/api#1 is merged, but its deploy looks stuck. Deploy: not heard of. Look at");
    expect(running("waiting", "CI: running")).toEqual([]);
    expect(heldUp(chain([step("blocked")]))).toEqual([]);
    expect(heldUp(undefined)).toEqual([]);
  });
});

describe("the one list", () => {
  test("each step is in the part its word says, by row, in the order of the rows", () => {
    const list = onYouList([row("a", ["Try: the pane", "Press: set the token", "Try: the phone"]), row("b", ["Decide: A or B?"]), row("c"), row("d", ["Press: revoke the key"])], new Map(), NOW);
    expect(shape(list)).toEqual(["press: a (set the token), d (revoke the key)", "decide: b (A or B?)", "try: a (the pane | the phone)"]);
    expect(list.parts.map((part) => part.count)).toEqual([2, 1, 2]);
    expect(list.count).toBe(5);
  });

  test("a chain that is ready counts, and one that is not stands apart and does not", () => {
    const rows = [row("ready", ["Try: it"]), row("held"), row("running")];
    const chains = new Map([["ready", READY], ["held", WAITING], ["running", chain([step("blocked", { note: "CI: failed" })], { startedAt: at(-1) })]]);
    const list = onYouList(rows, chains, NOW);
    expect(shape(list)).toEqual(["press: ready (+), running (Merge chain: acme/api#1 is blocked. CI: failed)", "try: ready (it)"]);
    expect(list.notYet.map((entry) => entry.row.id)).toEqual(["held"]);
    expect(list.count).toBe(3);
    expect(rows.map((one) => countOnYou(one, chains.get(one.id), NOW))).toEqual([2, 0, 1]);
  });

  test("a row under another one says which", () => {
    const list = onYouList([row("top"), row("mid", [], { depth: 1 }), row("low", ["Try: it"], { depth: 2 }), row("next", ["Try: it"], { depth: 1 }), row("other", ["Try: it"])], new Map(), NOW);
    expect(list.parts[2].entries.map((entry) => [entry.row.id, entry.under?.id ?? null])).toEqual([["low", "mid"], ["next", "top"], ["other", null]]);
  });

  test("with nothing on the owner every part is there and empty", () => {
    const list = onYouList([row("a")], new Map(), NOW);
    expect(list.parts.map((part) => part.name)).toEqual(["press", "decide", "try"]);
    expect(list).toMatchObject({ count: 0, notYet: [] });
  });
});
