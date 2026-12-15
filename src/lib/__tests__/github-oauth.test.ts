import { describe, expect, test } from "bun:test";

import { authorizeUrl, baseUrl, callbackUrl, loginFromCode, oauthConfig } from "../github-oauth";

const CONFIG = { clientId: "client-id", clientSecret: "client-secret" };
const CALLBACK = "https://backboard.test/api/auth/github/callback";

type Call = { url: string; init?: RequestInit };

function fakeGitHub(answers: { token?: Response; user?: Response }) {
  const calls: Call[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    if (url === "https://github.com/login/oauth/access_token") return answers.token ?? Response.json({ access_token: "gho_abc" });
    if (url === "https://api.github.com/user") return answers.user ?? Response.json({ login: "wemby" });
    throw new Error(`unexpected call to ${url}`);
  }) as typeof fetch;
  return { calls, fetchImpl };
}

describe("GitHub sign-in", () => {
  test("needs both the client id and the secret", () => {
    expect(oauthConfig({})).toBeNull();
    expect(oauthConfig({ GITHUB_CLIENT_ID: "a" })).toBeNull();
    expect(oauthConfig({ GITHUB_CLIENT_ID: " a ", GITHUB_CLIENT_SECRET: "b" })).toEqual({ clientId: "a", clientSecret: "b" });
  });

  test("works out where it lives", () => {
    const request = new Request("http://localhost:3000/api/auth/github?x=1");
    expect(baseUrl(request, {})).toBe("http://localhost:3000");
    expect(baseUrl(request, { BACKBOARD_URL: "https://backboard.test/" })).toBe("https://backboard.test");
    expect(callbackUrl("https://backboard.test")).toBe(CALLBACK);
  });

  test("sends the person to GitHub with the state and no scope", () => {
    const url = new URL(authorizeUrl(CONFIG, CALLBACK, "state-123"));
    expect(url.origin + url.pathname).toBe("https://github.com/login/oauth/authorize");
    expect(url.searchParams.get("client_id")).toBe("client-id");
    expect(url.searchParams.get("redirect_uri")).toBe(CALLBACK);
    expect(url.searchParams.get("state")).toBe("state-123");
    expect(url.searchParams.has("scope")).toBe(false);
    expect(url.toString()).not.toContain("client-secret");
  });

  test("swaps the code for a login, keeping the secret and the token out of URLs", async () => {
    const { calls, fetchImpl } = fakeGitHub({});
    expect(await loginFromCode(CONFIG, "the-code", CALLBACK, fetchImpl)).toBe("wemby");
    expect(calls.map((call) => call.url)).toEqual([
      "https://github.com/login/oauth/access_token",
      "https://api.github.com/user",
    ]);
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({
      client_id: "client-id",
      client_secret: "client-secret",
      code: "the-code",
      redirect_uri: CALLBACK,
    });
    expect(new Headers(calls[1].init?.headers).get("authorization")).toBe("Bearer gho_abc");
  });

  test("gives nobody when GitHub refuses the code or the token", async () => {
    const refused = fakeGitHub({ token: Response.json({ error: "bad_verification_code" }) });
    expect(await loginFromCode(CONFIG, "bad", CALLBACK, refused.fetchImpl)).toBeNull();
    expect(refused.calls).toHaveLength(1);

    const down = fakeGitHub({ token: new Response("no", { status: 500 }) });
    expect(await loginFromCode(CONFIG, "x", CALLBACK, down.fetchImpl)).toBeNull();

    const noUser = fakeGitHub({ user: new Response("no", { status: 401 }) });
    expect(await loginFromCode(CONFIG, "x", CALLBACK, noUser.fetchImpl)).toBeNull();

    const odd = fakeGitHub({ user: Response.json({ id: 1 }) });
    expect(await loginFromCode(CONFIG, "x", CALLBACK, odd.fetchImpl)).toBeNull();
  });
});
