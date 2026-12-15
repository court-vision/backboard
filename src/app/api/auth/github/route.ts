import { randomBytes } from "node:crypto";

import { NextResponse } from "next/server";

import { authorizeUrl, baseUrl, callbackUrl, oauthConfig, STATE_COOKIE, STATE_COOKIE_PATH } from "@/lib/github-oauth";
import { sessionSecret } from "@/lib/session";

export const dynamic = "force-dynamic";

/** Sends the person to GitHub to sign in. */
export async function GET(request: Request) {
  const base = baseUrl(request);
  const config = oauthConfig();
  if (!config || !sessionSecret()) return NextResponse.redirect(`${base}/sign-in?error=setup`);

  // GitHub hands this value back; the callback only trusts a code that comes with it.
  const state = randomBytes(24).toString("base64url");
  const response = NextResponse.redirect(authorizeUrl(config, callbackUrl(base), state));
  response.cookies.set(STATE_COOKIE, state, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: STATE_COOKIE_PATH,
    maxAge: 600,
  });
  return response;
}
