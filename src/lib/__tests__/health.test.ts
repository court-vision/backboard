import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { health } from "../health";
import { testDb } from "./pglite";

const original = console.error;
let logged: string[];
beforeEach(() => {
  logged = [];
  console.error = (...parts: unknown[]) => void logged.push(parts.map(String).join(" "));
});
afterEach(() => {
  console.error = original;
});

describe("the health check", () => {
  test("answers 200 once the database is reached and the schema is up to date", async () => {
    const db = await testDb();
    const answer = await health(async () => db);
    expect(answer.status).toBe(200);
    expect(await answer.text()).toBe("ok");
    expect(answer.headers.get("Cache-Control")).toBe("no-store");
    expect(logged).toEqual([]);
  });

  test("answers 503 while the database cannot be reached, and tells the caller nothing about why", async () => {
    const answer = await health(() => Promise.reject(new Error("connect ECONNREFUSED db.internal:5432")));
    expect(answer.status).toBe(503);
    expect(await answer.text()).toBe("not ready");
    expect(logged).toEqual(["backboard health: not ready: connect ECONNREFUSED db.internal:5432"]);
  });

  test("turns to 200 as soon as a later try gets through", async () => {
    const db = await testDb();
    let tries = 0;
    const flaky = async () => {
      tries += 1;
      if (tries < 3) throw new Error("the database is starting up");
      return db;
    };
    expect((await health(flaky)).status).toBe(503);
    expect((await health(flaky)).status).toBe(503);
    expect((await health(flaky)).status).toBe(200);
  });
});
