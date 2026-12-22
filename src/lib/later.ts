/**
 * One more look, a moment after GitHub reported something.
 *
 * GitHub reports a comment and never an emoji, and a review bot uses both: it
 * comments that it has begun or finished, and puts its eyes on the pull
 * request or its thumb up a few seconds later. So a bot's comment is read
 * twice, at once and after those seconds. Every look has one report behind it
 * and asks for no other, so nothing here repeats by itself.
 */

const MOMENT_MS = 10_000;

const waiting = new Map<string, ReturnType<typeof setTimeout>>();

/** Runs `look` once, a moment from now. A second call for the same `about` before that takes the place of the first. */
export function later(about: string, look: () => Promise<void>, ms = MOMENT_MS): void {
  clearTimeout(waiting.get(about));
  const timer = setTimeout(() => {
    waiting.delete(about);
    look().catch((error) => console.error(`The second look at ${about} failed:`, error));
  }, ms);
  timer.unref(); // a process that is told to stop does not stay for it
  waiting.set(about, timer);
}
