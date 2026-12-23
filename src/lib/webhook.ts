import { createHmac, timingSafeEqual } from "node:crypto";

import { advance, stepsFor, type Advance, type Report } from "./chain";
import type { Db } from "./db";
import { isBot } from "./facts";
import type { GitHub } from "./github";
import { later } from "./later";

/**
 * GitHub tells Backboard when something a chain waits for has happened: a
 * pull request merged, a check finished, a review landed, a deploy changed
 * state. Each report is checked against the shared secret, matched to the
 * steps it is about, and those chains are looked at again. Nothing polls. A
 * bot's comment is looked at once more a moment later: see later.ts.
 */

type Env = Record<string, string | undefined>;

const MIN_SECRET_LENGTH = 16;

/** The secret GitHub signs its reports with. Too short a secret counts as none. */
export function webhookSecret(env: Env = process.env): string | null {
  const secret = env.GITHUB_WEBHOOK_SECRET?.trim() ?? "";
  return secret.length >= MIN_SECRET_LENGTH ? secret : null;
}

/** True when `signature` (the X-Hub-Signature-256 header) is GitHub's signature of `body` under `secret`. */
export function signedBy(secret: string, body: string, signature: string | null): boolean {
  if (!signature?.startsWith("sha256=")) return false;
  const given = Buffer.from(signature.slice("sha256=".length), "hex");
  const expected = createHmac("sha256", secret).update(body, "utf8").digest();
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/**
 * The body of a request, or null once it is longer than `max` bytes. The body has to be read before
 * its signature can be checked, so anyone can send one. It is counted as it arrives and let go at the
 * limit, because a request may give a wrong length or none.
 */
export async function bodyWithin(request: Request, max: number): Promise<string | null> {
  if (Number(request.headers.get("content-length") ?? 0) > max) return null;
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks).toString("utf8");
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
}

type Payload = {
  repository?: { full_name?: unknown };
  pull_request?: { number?: unknown };
  issue?: { number?: unknown; pull_request?: unknown };
  comment?: { user?: { login?: unknown } | null };
  check_run?: { head_sha?: unknown };
  check_suite?: { head_sha?: unknown };
  sha?: unknown;
  deployment?: { sha?: unknown };
};

const text = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);
const whole = (value: unknown): number | null => (typeof value === "number" && Number.isInteger(value) && value > 0 ? value : null);

/** What a GitHub event is about, in the chain's terms, or null when it is about nothing a chain waits for. */
export function reportOf(event: string, payload: Payload): Report | null {
  const repo = text(payload.repository?.full_name);
  if (!repo) return null;
  switch (event) {
    case "pull_request":
    case "pull_request_review":
    case "pull_request_review_thread": {
      const pr = whole(payload.pull_request?.number);
      return pr ? { kind: "pr", repo, pr } : null;
    }
    case "issue_comment": {
      // A pull request's conversation is an issue's. Comments on plain issues are not for a chain.
      const pr = payload.issue?.pull_request ? whole(payload.issue.number) : null;
      return pr ? { kind: "pr", repo, pr } : null;
    }
    case "check_run": {
      const sha = text(payload.check_run?.head_sha);
      return sha ? { kind: "head", repo, sha } : null;
    }
    case "check_suite": {
      const sha = text(payload.check_suite?.head_sha);
      return sha ? { kind: "head", repo, sha } : null;
    }
    case "status": {
      const sha = text(payload.sha);
      return sha ? { kind: "head", repo, sha } : null;
    }
    case "deployment_status": {
      const sha = text(payload.deployment?.sha);
      return sha ? { kind: "deploy", repo, sha } : null;
    }
    default:
      return null;
  }
}

export type Handled = { status: number; body: Record<string, unknown> };

/** One report from GitHub, start to finish. The route file hands it the request's parts; tests call it directly. */
export async function handleWebhook(
  input: { event: string | null; signature: string | null; body: string },
  deps: { secret: string | null; github: GitHub | null; getDb: () => Promise<Db>; later?: typeof later },
): Promise<Handled> {
  if (!deps.secret) {
    return { status: 503, body: { error: `The webhook is off: set GITHUB_WEBHOOK_SECRET to at least ${MIN_SECRET_LENGTH} characters.` } };
  }
  if (!signedBy(deps.secret, input.body, input.signature)) {
    return { status: 401, body: { error: "The signature does not match." } };
  }
  if (input.event === "ping") return { status: 200, body: { ok: true, pong: true } };

  let payload: Payload;
  try {
    payload = JSON.parse(input.body) as Payload;
  } catch {
    return { status: 400, body: { error: "The body is not JSON." } };
  }
  const report = input.event ? reportOf(input.event, payload) : null;
  if (!report) return { status: 200, body: { ok: true, ignored: true } };

  const db = await deps.getDb();
  const rows = await stepsFor(db, report);
  if (rows.size === 0) return { status: 200, body: { ok: true, steps: 0 } };
  if (!deps.github) {
    return { status: 503, body: { error: "A chain waits on this, but BACKBOARD_GITHUB_TOKEN is not set, so GitHub cannot be read." } };
  }

  const { github } = deps;
  if (report.kind === "pr" && input.event === "issue_comment" && isBot(text(payload.comment?.user?.login) ?? "")) {
    (deps.later ?? later)(`${report.repo}#${report.pr}`, async () => {
      for (const [rowId, keys] of await stepsFor(db, report)) await advance(db, github, rowId, keys);
    });
  }

  const outcome: Record<string, Advance> = {};
  for (const [rowId, keys] of rows) outcome[rowId] = await advance(db, github, rowId, keys);
  // If GitHub could not be read, say so with a failing status: GitHub then shows the delivery as failed and can send it again.
  const failed = Object.values(outcome).some((result) => result.errors.length > 0);
  return { status: failed ? 502 : 200, body: { ok: !failed, rows: outcome } };
}
