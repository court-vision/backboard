import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * The sign-in cookie: who signed in and until when, with a signature so it
 * cannot be made up or changed. No table of sessions is kept.
 */

export const SESSION_COOKIE = "backboard_session";
export const SESSION_DAYS = 30;

export type Session = { login: string; expires: number };

const encode = (text: string) => Buffer.from(text, "utf8").toString("base64url");
const mac = (text: string, secret: string) => createHmac("sha256", secret).update(text).digest();

export function signSession(session: Session, secret: string): string {
  const payload = encode(JSON.stringify(session));
  return `${payload}.${mac(payload, secret).toString("base64url")}`;
}

/** The session a cookie holds, or null when it is missing, altered or expired. */
export function readSession(token: string | undefined, secret: string, now = Date.now()): Session | null {
  if (!token) return null;
  const dot = token.indexOf(".");
  if (dot < 1) return null;
  const payload = token.slice(0, dot);
  const given = Buffer.from(token.slice(dot + 1), "base64url");
  const expected = mac(payload, secret);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const session = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Partial<Session>;
    if (typeof session.login !== "string" || typeof session.expires !== "number") return null;
    if (session.expires <= now) return null;
    return { login: session.login, expires: session.expires };
  } catch {
    return null;
  }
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
