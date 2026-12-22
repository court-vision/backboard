/**
 * Tells the open screens that a row's merge chain moved, so a chain is seen
 * moving without a reload. A chain moves when GitHub reports or the owner
 * presses a button, and both arrive at this server, so the write that moved
 * it says so here and each open screen (see app/api/live) draws itself again.
 * Nothing polls.
 *
 * It also tells them that a row or its doc was written, so that the copy of
 * the text a screen searches in (see lib/text-copy) is brought up to date.
 *
 * It reaches the screens this process holds, which is all of them: Backboard
 * runs as one process. A screen that lost its connection, as on a deploy,
 * connects again by itself and draws once if it missed something.
 */

/** What happened to a row: its merge chain moved, or what it says was written. A chain's move changes what it says too. */
export type Change = "chain" | "text";
type Listener = (rowId: string, change: Change) => void;

// Next.js bundles each route on its own, so a variable of this module could exist more than once
// in the process. The one on globalThis does not.
type Shared = {
  listeners: Set<Listener>;
  /** This process, and how many moves it has told of. Together they are the mark. */
  process: string;
  moves: number;
  /** How many times what a row says changed: the moves, and every write of a row or a doc. */
  writes: number;
  /** The connections that are open, each as the function that ends it. */
  open: Set<() => void>;
  /** The host asked this process to stop. */
  stopping: boolean;
};

function shared(): Shared {
  const holder = globalThis as typeof globalThis & { __backboardLive?: Shared };
  if (!holder.__backboardLive) {
    const made: Shared = { listeners: new Set(), process: Date.now().toString(36), moves: 0, writes: 0, open: new Set(), stopping: false };
    holder.__backboardLive = made;
    process.once("SIGTERM", () => {
      made.stopping = true;
      for (const end of [...made.open]) end();
    });
  }
  return holder.__backboardLive;
}

/**
 * Calls `end` when the process is asked to stop, until the returned function
 * is called. The host lets a process finish what it is answering first, and a
 * connection that is held open would never finish. The browser at the other
 * end connects again, to the process that took over.
 */
export function holdOpen(end: () => void): () => void {
  const { open, stopping } = shared();
  open.add(end);
  if (stopping) queueMicrotask(end);
  return () => {
    open.delete(end);
  };
}

/**
 * Where the telling stands. A page takes the mark before it reads the rows,
 * and each connection is told the mark it starts from: when the two differ,
 * something moved in between, or in a process before this one, and the page
 * draws itself again.
 */
export function liveMark(): string {
  const { process, moves } = shared();
  return `${process}-${moves}`;
}

/** The same for the text of the rows, by which a screen knows whether its copy is the newest. */
export function textMark(): string {
  const { process, writes } = shared();
  return `${process}-${writes}`;
}

function tell(rowId: string, change: Change): void {
  shared().writes += 1;
  for (const listener of shared().listeners) {
    // One screen whose connection broke must not stop the chain that is moving, nor the other screens.
    try {
      listener(rowId, change);
    } catch (error) {
      console.error("backboard: a screen could not be told of a change", error);
    }
  }
}

/** A row's chain moved. Called once the move can be read. */
export function announce(rowId: string): void {
  shared().moves += 1;
  tell(rowId, "chain");
}

/** A row or its doc was written. Called once what was written can be read. */
export function announceText(rowId: string): void {
  tell(rowId, "text");
}

/** Calls `listener` for every change, until the returned function is called. */
export function follow(listener: Listener): () => void {
  const { listeners } = shared();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
