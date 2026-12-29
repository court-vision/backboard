/**
 * One more look, some time after GitHub reported something. There are three:
 *
 * - A moment after a bot commented. GitHub reports a comment and never an
 *   emoji, and a review bot uses both: it comments that it has begun or
 *   finished, and puts its eyes on the pull request or its thumb up a few
 *   seconds later. So a bot's comment is read twice, at once and then.
 * - When a deploy has been silent for too long (`watchSteps` in chain.ts).
 * - When GitHub can be read again, or may be, after it could not be (the same).
 *
 * Every look has one report behind it and asks for no other, so nothing here
 * repeats by itself. Only a look that could not be made is made again, because
 * nothing else would ask for it: when the database was away, and when GitHub
 * was, each time after a longer wait.
 */

const MOMENT_MS = 10_000;
const RETRY_MS = 30_000;
// A timer set for longer than this goes off at once.
const LONGEST_MS = 2 ** 31 - 1;

// Next.js bundles each route on its own, so a variable of this module could exist more than once
// in the process. The one on globalThis does not.
const held = globalThis as typeof globalThis & { __backboardLater?: Map<string, ReturnType<typeof setTimeout>> };
const waiting = (held.__backboardLater ??= new Map());

/**
 * Runs `look` once, a moment from now or in `ms`. A second call for the same
 * `about` before that takes the place of the first. A look that fails is tried
 * again after `retryMs`, and each time after that waits twice as long.
 */
export function later(about: string, look: () => Promise<void>, ms = MOMENT_MS, retryMs = RETRY_MS): void {
  clearTimeout(waiting.get(about));
  const timer = setTimeout(() => {
    waiting.delete(about);
    look().catch((error) => {
      console.error(`The later look at ${about} failed, and will be tried again:`, error);
      if (!waiting.has(about)) later(about, look, retryMs, retryMs * 2);
    });
  }, Math.min(Math.max(ms, 0), LONGEST_MS));
  timer.unref(); // a process that is told to stop does not stay for it
  waiting.set(about, timer);
}
