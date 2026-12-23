import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * The sign-in cookie: who signed in and until when, with a signature so it
 * cannot be made up or changed. No table of sessions is kept.
 */

export const SESSION_COOKIE = "backboard_session";
export const SESSION_DAYS = 30;

export type Session = { login: string; expires: number };

const mac = (text: string, secret: string) => createHmac("sha256", secret).update(text).digest();

/** A value as text that carries its own signature, so it cannot be made up or changed. Anyone can read it. */
export function seal(value: unknown, secret: string): string {
  const payload = Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
  return `${payload}.${mac(payload, secret).toString("base64url")}`;
}

/** The value `seal` signed with this secret, or null when it was altered, or signed with another. */
export function unseal(token: string, secret: string): unknown {
  const dot = token.indexOf(".");
  if (dot < 1) return null;
  const payload = token.slice(0, dot);
  const given = Buffer.from(token.slice(dot + 1), "base64url");
  const expected = mac(payload, secret);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    return JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return null;
  }
}

export const signSession = (session: Session, secret: string): string => seal(session, secret);

/** The session a cookie holds, or null when it is missing, altered or expired. */
export function readSession(token: string | undefined, secret: string, now = Date.now()): Session | null {
  if (!token) return null;
  const session = unseal(token, secret) as Partial<Session> | null;
  if (typeof session?.login !== "string" || typeof session.expires !== "number") return null;
  if (session.expires <= now) return null;
  return { login: session.login, expires: session.expires };
}

export function newSession(login: string, now = Date.now()): Session {
  return { login, expires: now + SESSION_DAYS * 24 * 60 * 60 * 1000 };
}

/** The secret that signs cookies. Too short a secret counts as none. */
export function sessionSecret(env: Record<string, string | undefined> = process.env): string | null {
  const secret = env.SESSION_SECRET?.trim() ?? "";
  return secret.length >= 32 ? secret : null;
}

/** The GitHub logins allowed in, lowercased. Empty means nobody. */
export function allowedLogins(env: Record<string, string | undefined> = process.env): string[] {
  return (env.ALLOWED_GITHUB_LOGINS ?? "")
    .split(",")
    .map((login) => login.trim().toLowerCase())
    .filter(Boolean);
}

export function isAllowed(login: string, env: Record<string, string | undefined> = process.env): boolean {
  return allowedLogins(env).includes(login.trim().toLowerCase());
}
