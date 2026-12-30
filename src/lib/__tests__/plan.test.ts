import { describe, expect, test } from "bun:test";

import { changeSteps, hisSteps, planSteps } from "../plan";

const DOC = `Lead.

## Plan

- [x] Build it
- [ ] **Decide:** which one, A
  or B?
  - A is quick.
  - B lasts.

  \`\`\`
  - [ ] not a step
  \`\`\`
- [ ] Ship it
  1. [ ] Press: the switch
- [ ] Try: the list
- [ ] Try: the list
- [x] Press: the old switch

### Later
* [ ] Try: it on a phone

## Rules
- [ ] Try: a box outside the plan
`;

describe("the steps of a plan", () => {
  test("each has its words on one line, whether it is done, what it asks of the owner, and what is under it", () => {
    expect(planSteps(DOC).map((step) => [step.done, step.ask.kind, step.text])).toEqual([
      [true, null, "Build it"],
      [false, "decide", "**Decide:** which one, A or B?"],
      [false, null, "Ship it"],
      [false, "press", "Press: the switch"],
      [false, "try", "Try: the list"],
      [false, "try", "Try: the list"],
      [true, "press", "Press: the old switch"],
      [false, "try", "Try: it on a phone"],
    ]);
    expect(planSteps(DOC)[1].under).toBe("- A is quick.\n- B lasts.\n\n```\n- [ ] not a step\n```");
    expect(planSteps("No plan here.\n- [ ] Try: it")).toEqual([]);
  });

  test("what is indented with tabs is under its step as well", () => {
    const doc = "## Plan\n- [ ] Decide: A or B?\n\t- A is quick.\n\t\t- And cheap.\n\t- [ ] Try: both";
    const [step, inner] = planSteps(`${doc}\n- [ ] Ship it`);
    expect(step.under).toBe("- A is quick.\n    - And cheap.\n- [ ] Try: both");
    expect(inner).toMatchObject({ text: "Try: both", under: "" });
    expect(changeSteps(`${doc}\n- [ ] Ship it`, [{ key: "0 Decide: A or B?", done: false, note: "A." }, { key: "0 Try: both", done: false, note: "Fine." }], "wemby").text).toBe(
      `${doc}\n      - **wemby:** Fine.\n  - **wemby:** A.\n- [ ] Ship it`,
    );
  });

  test("a command between three backticks on one line does not hide the steps after it", () => {
    expect(planSteps("```bun run dev```\n\n## Plan\n- [ ] Try: it").map((step) => step.text)).toEqual(["Try: it"]);
    // And a line that names a language opens a block, and never closes one.
    expect(planSteps("## Plan\n```\na\n```sh\n- [ ] Try: not a step\n```\n- [ ] Try: it").map((step) => step.text)).toEqual(["Try: it"]);
  });

  test("what is on the owner is the open ones that are his, and two with the same words are two", () => {
    expect(hisSteps(DOC).map((step) => step.key)).toEqual([
      "0 **Decide:** which one, A or B?",
      "0 Press: the switch",
      "0/2 Try: the list",
      "1/2 Try: the list",
      "0 Try: it on a phone",
    ]);
  });
});

describe("what the owner changes in a plan", () => {
  const WHO = "wemby, 2026-12-30";
  const change = (key: string, done: boolean, note = "") => ({ key, done, note });

  test("a tick and a note change the step's own lines and no others", () => {
    const next = changeSteps(DOC, [change("0 **Decide:** which one, A or B?", true, " B, \n it lasts. "), change("1/2 Try: the list", true), change("0 Press: the switch", false, "Where is it?")], WHO);
    expect(next).toMatchObject({ missed: [], ticked: true, unticked: false, changed: true });
    const before = DOC.split("\n");
    const lines = next.text.split("\n");
    expect(lines.filter((line) => !before.includes(line))).toEqual([
      "- [x] **Decide:** which one, A",
      "  - **wemby, 2026-12-30:** B, it lasts.",
      "     - **wemby, 2026-12-30:** Where is it?",
      "- [x] Try: the list",
    ]);
    // Each note is the last thing under its step.
    expect(lines[lines.indexOf("  - **wemby, 2026-12-30:** B, it lasts.") + 1]).toBe("- [ ] Ship it");
    expect(planSteps(next.text).filter((step) => step.done).map((step) => step.key)).toEqual(["0 Build it", "0 **Decide:** which one, A or B?", "1/2 Try: the list", "0 Press: the old switch"]);
    expect(planSteps(next.text)[3].under).toBe("- **wemby, 2026-12-30:** Where is it?");
  });

  test("notes on a step and on one inside it each stand under their own", () => {
    const doc = "## Plan\n- [ ] Decide: the color\n  - [ ] Decide: and in the dark?\n- [ ] Try: it";
    const next = changeSteps(doc, [change("0 Decide: the color", true, "Blue."), change("0 Decide: and in the dark?", true, "Gray."), change("0 Try: it", true, "Fine.")], WHO).text;
    expect(next).toBe(
      `## Plan\n- [x] Decide: the color\n  - [x] Decide: and in the dark?\n    - **${WHO}:** Gray.\n  - **${WHO}:** Blue.\n- [x] Try: it\n  - **${WHO}:** Fine.`,
    );
    expect(planSteps(next)[1].under).toBe(`- **${WHO}:** Gray.`);
  });

  test("a note stands after the last line of the step, also when that line is at the left edge", () => {
    const doc = "## Plan\n- [ ] Decide: the color\n  - [ ] Decide: and in the\ndark?\n- [ ] Try: it\n  - on a\nphone\n\nThe end.";
    expect(planSteps(doc).map((step) => step.under)).toEqual(["- [ ] Decide: and in the\ndark?", "", "- on a\nphone"]);
    expect(changeSteps(doc, [change("0 Decide: the color", true, "Blue."), change("0 Decide: and in the dark?", true, "Gray."), change("0 Try: it", true, "Fine.")], WHO).text).toBe(
      `## Plan\n- [x] Decide: the color\n  - [x] Decide: and in the\ndark?\n    - **${WHO}:** Gray.\n  - **${WHO}:** Blue.\n- [x] Try: it\n  - on a\nphone\n  - **${WHO}:** Fine.\n\nThe end.`,
    );
  });

  test("words right under a step that are not its own do not become its note's", () => {
    const doc = "## Plan\n- [ ] Try: it\n  | a |\nAll of it by Friday.";
    const next = changeSteps(doc, [change("0 Try: it", true, "Fine.")], WHO).text;
    expect(next).toBe(`## Plan\n- [x] Try: it\n  | a |\n  - **${WHO}:** Fine.\n\nAll of it by Friday.`);
  });

  test("a step that is gone, was reworded, or is not his is left alone and comes back", () => {
    const changes = [change("0 Try: the lists", true, "Fine."), change("0 Ship it", true)];
    expect(changeSteps(DOC, changes, WHO)).toEqual({ text: DOC, missed: changes, ticked: false, unticked: false, changed: false });
  });

  test("a step that says something else under it than he saw is left alone and comes back", () => {
    const doc = "## Plan\n- [ ] Decide: the color\n  - A is red\n  - [ ] a thread's step\n- [ ] Try: it";
    const seen = planSteps(doc)[0].under;
    const pick = { ...change("0 Decide: the color", true, "A."), seen };
    const phone = { ...change("0 Try: it", true), seen: "" };
    const other = doc.replace("A is red", "A is blue");
    const next = changeSteps(other, [pick, phone], WHO);
    expect(next.missed).toEqual([pick]);
    expect(next.text).toBe(other.replace("[ ] Try", "[x] Try"));
    expect(changeSteps(`${doc}\n  It moved to the other page.`, [phone], WHO)).toMatchObject({ missed: [phone], changed: false });
  });

  test("a box that was ticked under a step, and the note he has just saved, do not stand in his way", () => {
    const doc = "## Plan\n- [ ] Decide: the color\n    - A is red\n    - [ ] a thread's step";
    const pick = { ...change("0 Decide: the color", true, "A."), seen: planSteps(doc)[0].under };
    const once = changeSteps(doc.replace("[ ] a thread's", "[x] a thread's"), [pick], WHO);
    expect(once).toMatchObject({ missed: [], ticked: true });
    // The answer to that Save got lost and he presses it again, or he went on typing meanwhile.
    expect(changeSteps(once.text, [pick], WHO)).toMatchObject({ missed: [], changed: false });
    expect(changeSteps(once.text, [{ ...pick, note: "No, B." }], WHO)).toMatchObject({ missed: [], changed: true });
  });

  test("when one of two steps with the same words is gone, a tick on either is not put on the other", () => {
    const changes = [change("0/2 Try: the list", true), change("1/2 Try: the list", true, "Fine.")];
    expect(changeSteps(DOC.replace("- [ ] Try: the list\n", ""), changes, WHO)).toMatchObject({ missed: changes, changed: false });
  });

  test("a tick can be taken back, and the same save twice writes its note once", () => {
    expect(changeSteps(DOC, [change("0 Press: the old switch", false)], WHO)).toMatchObject({ ticked: false, unticked: true, changed: true });
    const once = changeSteps(DOC, [change("0/2 Try: the list", true, "Good.")], WHO).text;
    expect(changeSteps(once, [change("0/2 Try: the list", true, "Good.")], WHO).changed).toBe(false);
    expect(changeSteps(once, [change("0/2 Try: the list", true, "Better.")], WHO).text).toContain("Good.\n  - **wemby, 2026-12-30:** Better.");
  });
});
