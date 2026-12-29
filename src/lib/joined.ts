/**
 * GitHub reports in bursts: a push alone brings a report for every check that
 * begins and every check that ends, many of them in the same second. Each one
 * has its step read again, and a read takes in everything there is. So of the
 * reports that arrive while a step is being read, one more read answers all.
 */

type Turn = { now: Promise<unknown>; next: Promise<unknown> | null };

// Next.js bundles each route on its own, so a variable of this module could exist more than once
// in the process. The one on globalThis does not.
const held = globalThis as typeof globalThis & { __backboardJoined?: Map<string, Turn> };
const turns = (held.__backboardJoined ??= new Map());

/**
 * Runs `look`, unless one for the same `about` is at work. Then it runs when
 * that one has ended, once for all who ask in the meantime, and each of them
 * gets what it finds. So whoever asks gets a look that began after the asking.
 */
export function joined<T>(about: string, look: () => Promise<T>): Promise<T> {
  const turn = turns.get(about);
  if (!turn) return begin(about, look);
  const next = () => begin(about, look);
  return (turn.next ??= turn.now.then(next, next)) as Promise<T>;
}

function begin<T>(about: string, look: () => Promise<T>): Promise<T> {
  const now = look();
  const turn: Turn = { now, next: null };
  turns.set(about, turn);
  const end = () => {
    if (!turn.next) turns.delete(about);
  };
  now.then(end, end);
  return now;
}
