import { redirect } from "next/navigation";

import { Logo } from "@/components/logo";
import { currentUser } from "@/lib/auth";
import { oauthConfig } from "@/lib/github-oauth";
import { allowedLogins, sessionSecret } from "@/lib/session";

export const dynamic = "force-dynamic";

const ERRORS: Record<string, string> = {
  "not-allowed": "That GitHub account is not on this Backboard's allow list.",
  failed: "The GitHub sign-in did not finish. Try again.",
  setup: "Sign-in is not set up yet.",
};

export default async function SignIn({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  if (await currentUser()) redirect("/");
  const { error } = await searchParams;
  const message = typeof error === "string" ? ERRORS[error] : undefined;

  const missing = [
    !oauthConfig() && "GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET",
    !sessionSecret() && "SESSION_SECRET (32 characters or more)",
    allowedLogins().length === 0 && "ALLOWED_GITHUB_LOGINS",
  ].filter((name): name is string => typeof name === "string");

  return (
    <main className="page narrow">
      <h1 className="signin-logo">
        <span className="visually-hidden">Backboard</span>
        <Logo mark={40} />
      </h1>
      {message && <p role="alert">{message}</p>}
      {missing.length > 0 ? (
        <p>Nobody can sign in until these are set on the server: {missing.join("; ")}.</p>
      ) : (
        <p>
          <a className="btn pri" href="/api/auth/github">
            Sign in with GitHub
          </a>
        </p>
      )}
    </main>
  );
}
