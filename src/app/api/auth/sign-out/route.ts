import { NextResponse } from "next/server";

import { baseUrl } from "@/lib/github-oauth";
import { SESSION_COOKIE } from "@/lib/session";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const response = NextResponse.redirect(`${baseUrl(request)}/sign-in`, 303);
  response.cookies.set(SESSION_COOKIE, "", { path: "/", maxAge: 0 });
  return response;
}
