import { createHash, timingSafeEqual } from "node:crypto";

/**
 * The connector is opened by one fixed token, sent in a request header on
 * every call. The person who adds the connector in Claude enters it once.
 * It is never read from the URL, which ends up in logs.
 */

const MIN_TOKEN_LENGTH = 24;

/** The tokens that open the connector. Several, comma separated, let one be swapped out without downtime. */
export function connectorTokens(env: Record<string, string | undefined> = process.env): string[] {
  return (env.BACKBOARD_CONNECTOR_TOKEN ?? "")
    .split(",")
    .map((token) => token.trim())
    .filter((token) => token.length >= MIN_TOKEN_LENGTH);
}

const digest = (text: string) => createHash("sha256").update(text).digest();

/** The token a request came with, if any. */
export function presented(request: Request): string | null {
  const authorization = request.headers.get("authorization");
  if (authorization) {
    const match = /^Bearer\s+(.+)$/i.exec(authorization.trim());
    if (match) return match[1].trim();
  }
  return request.headers.get("x-api-key")?.trim() || null;
}

const json = (status: number, error: string, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify({ error }), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", ...headers },
  });

/** Null when the request may go on, otherwise the answer that turns it away. */
export function refuse(request: Request, env: Record<string, string | undefined> = process.env): Response | null {
  const tokens = connectorTokens(env);
  if (tokens.length === 0) {
    // Never open by accident: with no token set, nobody gets in.
    return json(503, `The connector is off: set BACKBOARD_CONNECTOR_TOKEN to at least ${MIN_TOKEN_LENGTH} characters.`);
  }
  const given = presented(request);
  if (given) {
    const givenDigest = digest(given);
    // Compare every token, so the time taken says nothing about which one matched.
    let ok = false;
    for (const token of tokens) {
      if (timingSafeEqual(givenDigest, digest(token))) ok = true;
    }
    if (ok) return null;
  }
  return json(401, "Send the connector token as an Authorization: Bearer header.", {
    "www-authenticate": 'Bearer realm="backboard"',
  });
}
