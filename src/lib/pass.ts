import { createHmac } from "node:crypto";

import { connectorTokens, presented } from "./connector-auth";
import { seal, unseal } from "./session";

/**
 * How a thread's shell gets in to send a file or to fetch one: an image, or a design doc. A file
 * cannot go through a call of the connector: Claude would have to write out every byte of it. So the
 * connector's image and doc calls hand the thread a pass, and the thread's shell shows it to /image
 * or /doc. A pass opens the one it was made for and nothing else, and ends by itself. It is signed
 * with a key made from the connector's token, so it takes no setting of its own and stops working
 * when that token is taken away.
 */

export const PASS_MINUTES = 30;

type Env = Record<string, string | undefined>;
/** What a pass opens. */
export type PassFor = "image" | "doc";
export type Pass = { by: string | null; expires: number };

const keys = (what: PassFor, env: Env) => connectorTokens(env).map((token) => createHmac("sha256", token).update(`backboard ${what} pass`).digest("base64url"));

/** A new pass, or null when the connector is off. */
export function newPass(what: PassFor, by: string | null, env: Env = process.env, now = Date.now()): string | null {
  const [key] = keys(what, env);
  return key ? seal({ by, expires: now + PASS_MINUTES * 60_000 } satisfies Pass, key) : null;
}

/** The pass a request came with, or null when it has none, or one that is altered, has ended or is for something else. */
export function readPass(what: PassFor, request: Request, env: Env = process.env, now = Date.now()): Pass | null {
  const given = presented(request);
  if (!given) return null;
  for (const key of keys(what, env)) {
    const pass = unseal(given, key) as Partial<Pass> | null;
    if (typeof pass?.expires === "number" && pass.expires > now) return { by: typeof pass.by === "string" ? pass.by : null, expires: pass.expires };
  }
  return null;
}
