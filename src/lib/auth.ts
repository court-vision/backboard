import { cookies } from "next/headers";
import { redirect } from "next/navigation";

import { isAllowed, readSession, SESSION_COOKIE, SESSION_DAYS, sessionSecret } from "./session";

export type User = { login: string };

/**
 * Who is looking at the screen, or null. The allow list is checked on every
 * request, so taking a login off the list locks it out at once.
 */
export async function currentUser(): Promise<User | null> {
  // Local development only: skip GitHub. `next build` and `next start` never take this path.
  if (process.env.NODE_ENV === "development" && process.env.BACKBOARD_DEV_LOGIN) {
    return { login: process.env.BACKBOARD_DEV_LOGIN };
  }
  const secret = sessionSecret();
  if (!secret) return null;
  const jar = await cookies();
  const session = readSession(jar.get(SESSION_COOKIE)?.value, secret);
  if (!session || !isAllowed(session.login)) return null;
  return { login: session.login };
}

export async function requireUser(): Promise<User> {
  const user = await currentUser();
  if (!user) redirect("/sign-in");
  return user;
}

/**
 * Whether a posted form came from another site. The sign-in cookie is not sent with such a form
 * anyway, so this is a second lock on the same door, for every route the screen's buttons post to.
 */
export function fromAnotherSite(request: Request, base: string): boolean {
  const origin = request.headers.get("origin");
  return origin !== null && origin !== "" && origin !== new URL(base).origin && origin !== new URL(request.url).origin;
}

export const sessionCookieOptions = {
  httpOnly: true,
  sameSite: "lax" as const,
  secure: process.env.NODE_ENV === "production",
  path: "/",
  maxAge: SESSION_DAYS * 24 * 60 * 60,
};
