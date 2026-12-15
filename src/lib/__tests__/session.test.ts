import { describe, expect, test } from "bun:test";

import { allowedLogins, isAllowed, newSession, readSession, sessionSecret, signSession } from "../session";

const SECRET = "a-secret-that-is-at-least-32-chars-long";

describe("the sign-in cookie", () => {
  test("reads back what was signed", () => {
    const session = newSession("wemby", 1_000);
    expect(readSession(signSession(session, SECRET), SECRET, 2_000)).toEqual(session);
  });

  test("is refused when altered, signed with another secret, expired or missing", () => {
    const token = signSession(newSession("wemby", 1_000), SECRET);
    const [payload, signature] = token.split(".");
    const forged = Buffer.from(JSON.stringify({ login: "someone-else", expires: 9e15 })).toString("base64url");
    expect(readSession(`${forged}.${signature}`, SECRET, 2_000)).toBeNull();
    expect(readSession(`${payload}.${signature.slice(0, -2)}AA`, SECRET, 2_000)).toBeNull();
    expect(readSession(token, "another-secret-that-is-32-chars-long!!", 2_000)).toBeNull();
    expect(readSession(token, SECRET, newSession("wemby", 1_000).expires)).toBeNull();
    expect(readSession(undefined, SECRET)).toBeNull();
    expect(readSession("", SECRET)).toBeNull();
    expect(readSession("no-dot", SECRET)).toBeNull();
    expect(readSession(".", SECRET)).toBeNull();
  });

  test("a short secret counts as no secret", () => {
    expect(sessionSecret({ SESSION_SECRET: "short" })).toBeNull();
    expect(sessionSecret({})).toBeNull();
    expect(sessionSecret({ SESSION_SECRET: ` ${SECRET} ` })).toBe(SECRET);
  });
});

describe("the allow list", () => {
  test("matches GitHub logins whatever their case, and an empty list lets nobody in", () => {
    const env = { ALLOWED_GITHUB_LOGINS: " Wemby , someone " };
    expect(allowedLogins(env)).toEqual(["wemby", "someone"]);
    expect(isAllowed("WEMBY", env)).toBe(true);
    expect(isAllowed("other", env)).toBe(false);
    expect(isAllowed("wemby", {})).toBe(false);
    expect(isAllowed("", { ALLOWED_GITHUB_LOGINS: "," })).toBe(false);
  });
});
