import { describe, expect, test } from "bun:test";

import { docOf, fieldsOf, fileOf, readFile, type Fields } from "../front-matter";

const NOW: Fields = { title: "The desk", status: "Waiting", waitingOn: "the build", threadUrl: "https://example.com/t", parentId: "app", archived: false };
const FILE = "---\ntitle: The desk\nstatus: Waiting\nwaiting_on: the build\nthread: https://example.com/t\nparent: app\n---\n\n## Plan\n- [ ] Build it\n";

describe("a row's file", () => {
  test("opens with every field, an empty one too, and reads back as it was written", () => {
    expect(fileOf(NOW, "## Plan\n- [ ] Build it\n")).toBe(FILE);
    expect(readFile(FILE, null)).toEqual({ fields: NOW, text: "## Plan\n- [ ] Build it\n" });
    expect(fieldsOf(FILE)).toEqual(NOW);
    const bare = fileOf({ title: "New", status: "Not started", waitingOn: null, threadUrl: null, parentId: null, archived: true }, "");
    expect(bare).toBe("---\ntitle: New\nstatus: Not started\nwaiting_on:\nthread:\nparent:\narchived: true\n---\n");
    expect(fieldsOf(bare)).toMatchObject({ waitingOn: null, archived: true });
  });

  test("a value is the rest of its line, whatever is in it, and may stand in quotes", () => {
    const { fields } = readFile('---\ntitle: "Search: the \'old\' one"\nstatus: In review # soon\nwaiting_on: 5 PM: the "last" game\n---\nx', null);
    expect(fields).toMatchObject({ title: "Search: the 'old' one", status: "In review # soon", waitingOn: '5 PM: the "last" game' });
  });

  test("quotes that are a part of a value are still there after it is written and read", () => {
    for (const title of ['"Any word"', "'One'", '""', '""Two""', '"a" and "b"', "'it's'", '"', "'\"x\"'"]) {
      expect(fieldsOf(fileOf({ ...NOW, title, status: title }, ""))).toEqual({ ...NOW, title, status: title });
    }
  });

  test("what is empty before the first line of dashes is nothing", () => {
    for (const before of ["\n", "\uFEFF", "\uFEFF \r\n\n", "  \n\t\n"]) {
      expect(readFile(`${before}---\nstatus: Done\n---\n\nText.`, NOW)).toEqual({ fields: { ...NOW, status: "Done" }, text: "Text." });
      expect(() => readFile(`${before}---\nstatus: Done\nand more\n---\n`, NOW)).toThrow("The fields at the top could not be read");
    }
    expect(readFile("\n\nText.", NOW).text).toBe("Text.");
  });

  test("a field that is left out stays, and one with nothing after it is cleared", () => {
    expect(readFile("---\nstatus: In progress\nwaiting_on:\n---\nText.", NOW)).toEqual({ fields: { ...NOW, status: "In progress", waitingOn: null }, text: "Text." });
    // After an edit, a field that is not there was taken out.
    expect(readFile("---\ntitle: The desk\nstatus: Done\n---\n", NOW, { whole: true }).fields).toEqual({ title: "The desk", status: "Done", waitingOn: null, threadUrl: null, parentId: null, archived: false });
  });

  test("a file with no fields is all doc, and so is one that opens with a rule", () => {
    expect(readFile("## Plan\n- [ ] x", NOW)).toEqual({ fields: NOW, text: "## Plan\n- [ ] x" });
    expect(docOf("---\n\nA line above.\n\n---\n\nMore.")).toBe("---\n\nA line above.\n\n---\n\nMore.");
    expect(fieldsOf("An old version.")).toBeNull();
    expect(fieldsOf("---\ncolor: red\n---\nAn old version.")).toBeNull();
  });

  test("what cannot be right is refused in plain words", () => {
    const refused = (file: string, why: string, now: Fields | null = NOW) => expect(() => readFile(file, now)).toThrow(why);
    refused("Just a doc.", "A new row needs a title", null);
    refused("---\nstatus: Done\n---\n", "The field title is empty", null);
    refused("---\nstatus:\n---\n", "The field status is empty");
    refused("---\ncolour: red\n---\n", "A row has no field colour. Its fields are title, status, waiting_on, thread, parent, archived.");
    refused("---\nstatus: Done\nstatus: Later\n---\n", "The field status is there twice");
    refused("---\nthread: javascript:alert(1)\n---\n", "The field thread has to be an http or https URL");
    refused("---\narchived: yes\n---\n", "The field archived is true or false");
    refused(`---\ntitle: ${"x".repeat(2001)}\n---\n`, "The field title is too long");
    // One dash line went missing, or a value ran on to a second line.
    refused("---\nstatus: Done\n\n## Plan\n- [ ] x", "The fields at the top could not be read");
    refused("---\nwaiting_on: the build\nand the review\n---\n", "The fields at the top could not be read");
  });
});
