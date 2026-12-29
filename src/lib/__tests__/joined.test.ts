import { describe, expect, test } from "bun:test";

import { joined } from "../joined";

/** A look that ends when the test says so, and counts how often it ran. */
function looks() {
  const ends: ((value: string) => void)[] = [];
  const fails: ((error: Error) => void)[] = [];
  const look = () =>
    new Promise<string>((resolve, reject) => {
      ends.push(resolve);
      fails.push(reject);
    });
  return { look, ends, fails };
}
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("reports that come in a burst", () => {
  test("one more look after the one at work answers all of them", async () => {
    const { look, ends } = looks();
    const first = joined("burst", look);
    const rest = Array.from({ length: 20 }, () => joined("burst", look));
    expect(ends).toHaveLength(1); // the others wait for it, since it may have read too early for them
    ends[0]("first");
    expect(await first).toBe("first");
    await settled();
    expect(ends).toHaveLength(2);
    ends[1]("second");
    expect(new Set(await Promise.all(rest))).toEqual(new Set(["second"]));
  });

  test("who asks while the second look is at work gets a third", async () => {
    const { look, ends } = looks();
    void joined("third", look);
    void joined("third", look);
    ends[0]("first");
    await settled();
    const late = joined("third", look);
    ends[1]("second");
    await settled();
    expect(ends).toHaveLength(3);
    ends[2]("third");
    expect(await late).toBe("third");
  });

  test("a look that fails does not hold up the next one, and nothing is left behind", async () => {
    const { look, ends, fails } = looks();
    const first = joined("fails", look);
    const next = joined("fails", look);
    fails[0](new Error("the database is away"));
    await expect(first).rejects.toThrow("the database is away");
    await settled();
    ends[1]("fine");
    expect(await next).toBe("fine");
    await settled();
    void joined("fails", look);
    expect(ends).toHaveLength(3); // nobody is at work, so it runs at once
  });

  test("looks at different things do not wait for each other", () => {
    const { look, ends } = looks();
    void joined("one", look);
    void joined("another", look);
    expect(ends).toHaveLength(2);
  });
});
