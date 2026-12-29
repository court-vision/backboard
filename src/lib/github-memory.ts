/**
 * What the GitHub client keeps between requests, so that a busy hour does not
 * use up the requests GitHub allows in one (5,000 for a person, counted over
 * everything that acts as that person, not only Backboard).
 *
 * - What GitHub last said at each address, with the mark it gave that answer
 *   (its ETag). The next read sends the mark along. When nothing changed GitHub
 *   answers so in an empty 304, which it does not count. Every read still asks
 *   GitHub, so this can never show something old as new.
 * - Until when GitHub takes no more requests. Asking all the same only gets
 *   refused, and GitHub may shut out for good who goes on.
 *
 * Both are lost with the process. Then the first read of each address counts
 * again, and the first refusal says until when.
 */

type Kept = { mark: string; said: unknown };
/** REST and GraphQL have a limit each. */
export type Door = "rest" | "graphql";
export type Shut = { until: number; words: string };

/** An answer is kept as the few fields that are used of it, a kilobyte or so. */
const MAX_KEPT = 2_000;

export class GitHubMemory {
  private kept = new Map<string, Kept>();
  private shut = new Map<Door, Shut>();

  constructor(private max = MAX_KEPT) {}

  at(address: string): Kept | undefined {
    return this.kept.get(address);
  }

  /** Keeps an answer, or with no mark forgets the one there was. The ones read longest ago make room. */
  keep(address: string, mark: string | null, said: unknown): void {
    this.kept.delete(address);
    if (!mark) return;
    this.kept.set(address, { mark, said });
    for (const oldest of this.kept.keys()) {
      if (this.kept.size <= this.max) break;
      this.kept.delete(oldest);
    }
  }

  shutFor(door: Door): Shut | null {
    const shut = this.shut.get(door);
    return shut && shut.until > Date.now() ? shut : null;
  }

  /** Shuts a door, and returns how it stands: refusals can cross on their way, and the one that lasts longest holds. */
  shutUntil(door: Door, shut: Shut): Shut {
    const before = this.shutFor(door);
    if (before && before.until > shut.until) return before;
    this.shut.set(door, shut);
    return shut;
  }
}

// Next.js bundles each route on its own, so a variable of this module could exist more than once
// in the process. The one on globalThis does not.
const held = globalThis as typeof globalThis & { __backboardGitHub?: { of: string; memory: GitHubMemory } };

/** The memory of this process. `of` names the GitHub and the token it is about: with another of either it starts empty. */
export function sharedMemory(of: string): GitHubMemory {
  if (held.__backboardGitHub?.of !== of) held.__backboardGitHub = { of, memory: new GitHubMemory() };
  return held.__backboardGitHub.memory;
}
