/**
 * Sign-in with GitHub, by hand: send the person to GitHub, get a code back,
 * swap it for a token, ask GitHub who they are, then throw the token away.
 * Backboard only wants the login name, to check it against the allow list.
 */

export const STATE_COOKIE = "backboard_oauth_state";
export const STATE_COOKIE_PATH = "/api/auth";

export type OAuthConfig = { clientId: string; clientSecret: string };

export function oauthConfig(env: Record<string, string | undefined> = process.env): OAuthConfig | null {
  const clientId = env.GITHUB_CLIENT_ID?.trim();
  const clientSecret = env.GITHUB_CLIENT_SECRET?.trim();
  return clientId && clientSecret ? { clientId, clientSecret } : null;
}

/** Where this deployment lives. BACKBOARD_URL wins; otherwise the address the request came to. */
export function baseUrl(request: Request, env: Record<string, string | undefined> = process.env): string {
  const set = env.BACKBOARD_URL?.trim().replace(/\/+$/, "");
  return set || new URL(request.url).origin;
}

export const callbackUrl = (base: string) => `${base}/api/auth/github/callback`;

export function authorizeUrl(config: OAuthConfig, redirectUri: string, state: string): string {
  const url = new URL("https://github.com/login/oauth/authorize");
  url.searchParams.set("client_id", config.clientId);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("state", state);
  // No scope: the login name is public, and Backboard asks for nothing more.
  url.searchParams.set("allow_signup", "false");
  return url.toString();
}

/** The GitHub login behind a sign-in code, or null when GitHub does not vouch for it. */
export async function loginFromCode(
  config: OAuthConfig,
  code: string,
  redirectUri: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string | null> {
  const tokenResponse = await fetchImpl("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({
      client_id: config.clientId,
      client_secret: config.clientSecret,
      code,
      redirect_uri: redirectUri,
    }),
    cache: "no-store",
  });
  if (!tokenResponse.ok) return null;
  const token = ((await tokenResponse.json()) as { access_token?: unknown }).access_token;
  if (typeof token !== "string" || token === "") return null;

  const userResponse = await fetchImpl("https://api.github.com/user", {
    headers: {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${token}`,
      "user-agent": "backboard",
    },
    cache: "no-store",
  });
  if (!userResponse.ok) return null;
  const login = ((await userResponse.json()) as { login?: unknown }).login;
  return typeof login === "string" && login !== "" ? login : null;
}
