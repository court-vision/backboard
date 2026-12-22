/**
 * Tells the open screens that a row's merge chain moved, so a chain is seen
 * moving without a reload. A chain moves when GitHub reports or the owner
 * presses a button, and both arrive at this server, so the write that moved
 * it says so here and each open screen (see app/api/live) draws itself again.
 * Nothing polls.
 *
 * It reaches the screens this process holds, which is all of them: Backboard
 * runs as one process. A screen that lost its connection, as on a deploy,
 * connects again by itself and draws once when it does.
 */

type Listener = (rowId: string) => void;

// Next.js bundles each route on its own, so a variable of this module could exist more than once
// in the process. The one on globalThis does not.
const shared = globalThis as typeof globalThis & { __backboardLive?: Set<Listener> };
const listeners = (shared.__backboardLive ??= new Set<Listener>());

/** A row's chain moved. */
export function announce(rowId: string): void {
  for (const listener of listeners) {
    // One screen whose connection broke must not stop the chain that is moving, nor the other screens.
    try {
      listener(rowId);
    } catch (error) {
      console.error("backboard: a screen could not be told that a chain moved", error);
    }
  }
}

/** Calls `listener` for every chain that moves, until the returned function is called. */
export function follow(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
