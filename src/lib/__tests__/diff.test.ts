import { expect, test } from "bun:test";

import { lineDiff } from "../diff";

test("the lines that are gone and the ones that are new, in the order of the text", () => {
  const before = "status: On you\n\n- [ ] Press: it\n- [ ] Build\n- [ ] Try: it\nEnd";
  const after = "status: Done\n\n- [x] Press: it\n  - Done.\n- [ ] Build\n- [x] Try: it\nEnd";
  expect(lineDiff(before, after)).toEqual(["- status: On you", "+ status: Done", "- - [ ] Press: it", "+ - [x] Press: it", "+   - Done.", "- - [ ] Try: it", "+ - [x] Try: it"]);
  expect(lineDiff(before, before)).toEqual([]);
  expect(lineDiff("a\nb", "a\nb\nb")).toEqual(["+ b"]);
  expect(lineDiff("a\na\nb", "a\nb")).toEqual(["- a"]);
});
