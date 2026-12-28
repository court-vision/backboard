import type { StepLook } from "@/lib/chain-status";

/**
 * How a status is tinted, in the list and on the open row. A status is still a word a thread set,
 * and the word is always shown: the tint only helps the eye find the rows that are on the owner,
 * finished, or set aside.
 */
export function tone(status: string): string {
  const word = status.trim().toLowerCase();
  if (word === "on you") return "t-you";
  if (word === "done") return "t-done";
  if (word === "later" || word === "waiting" || word === "not started") return "t-idle";
  return "t-go";
}

/** The same for how a pull request stands. One that is ready waits for the owner, so it is tinted as his. */
export const LOOK_TONE: Record<StepLook["look"], string> = { idle: "t-idle", checking: "t-wait", ready: "t-you", live: "t-live", done: "t-done", bad: "t-bad" };
