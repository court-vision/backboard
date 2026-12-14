import { timingSafeEqual } from "node:crypto";

import { cookies } from "next/headers";
import { NextResponse } from "next/server";

import { sessionCookieOptions } from "@/lib/auth";
import { baseUrl, callbackUrl, loginFromCode, oauthConfig, STATE_COOKIE, STATE_COOKIE_PATH } from "@/lib/github-oauth";
import { isAllowed, newSession, SESSION_COOKIE, sessionSecret, signSession } from "@/lib/session";

export const dynamic = "force-dynamic";

const same = (a: string, b: string) => {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
};

/** GitHub sends the person back here. Sign them in if GitHub vouches for a login on the allow list. */
export async function GET(request: Request) {
  const base = baseUrl(request);
  const to = (path: string) => {
    const response = NextResponse.redirect(`${base}${path}`);
    response.cookies.set(STATE_COOKIE, "", { path: STATE_COOKIE_PATH, maxAge: 0 });
    return response;
  };

  const config = oauthConfig();
  const secret = sessionSecret();
  if (!config || !secret) return to("/sign-in?error=setup");

  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const expected = (await cookies()).get(STATE_COOKIE)?.value;
  if (!code || !state || !expected || !same(state, expected)) return to("/sign-in?error=failed");

  const login = await loginFromCode(config, code, callbackUrl(base)).catch(() => null);
  if (!login) return to("/sign-in?error=failed");
  if (!isAllowed(login)) return to("/sign-in?error=not-allowed");

  const response = to("/");
  response.cookies.set(SESSION_COOKIE, signSession(newSession(login), secret), sessionCookieOptions);
  return response;
}
