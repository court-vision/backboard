import { beforeAll, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { Markdown } from "@/components/markdown";
import type { Db } from "../db";
import { newPass, PASS_MINUTES, readPass } from "../pass";
import { addImage, imageId, imageIds, imagePath, imageReport, imageSizes, MAX_IMAGE_BYTES, readImage } from "../images";
import { newSession, signSession } from "../session";
import { UserError } from "../user-error";
import { testDb } from "./pglite";

const TOKEN = "test-token-that-is-long-enough-0001";
const ENV = { BACKBOARD_CONNECTOR_TOKEN: TOKEN };

/** The start of each kind of file, which is all that says how large the image is. */
function png(width: number, height: number): Buffer {
  const head = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
  const size = Buffer.alloc(16);
  size.writeUInt32BE(width, 0);
  size.writeUInt32BE(height, 4);
  return Buffer.concat([head, size]);
}
function gif(width: number, height: number): Buffer {
  const size = Buffer.alloc(8);
  size.writeUInt16LE(width, 0);
  size.writeUInt16LE(height, 2);
  return Buffer.concat([Buffer.from("GIF89a"), size]);
}
/** A JPEG that says which way up it is, as a phone's does. */
function jpeg(width: number, height: number, orientation: number): Buffer {
  const exif = Buffer.from(`457869660000${"4d4d002a00000008"}${"0001"}${"01120003000000010"}00${orientation}0000${"00000000"}`, "hex");
  const app1 = Buffer.concat([Buffer.from([0xff, 0xe1, 0, exif.length + 2]), exif]);
  const sof = Buffer.from([0xff, 0xc0, 0, 17, 8, height >> 8, height & 255, width >> 8, width & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app1, sof, Buffer.alloc(16)]);
}

let db: Db;
beforeAll(async () => {
  db = await testDb();
});

describe("keeping an image", () => {
  test("it comes back byte for byte, with the size and kind its bytes give", async () => {
    const sent = png(1179, 2556);
    const image = await addImage(db, sent, "A thread");
    expect(image).toMatchObject({ type: "image/png", name: "PNG", width: 1179, height: 2556, bytes: sent.byteLength });
    const back = await readImage(db, image.id);
    expect(back).toMatchObject({ type: "image/png", bytes: sent.byteLength });
    expect(Buffer.from(await new Response(back!.data).arrayBuffer()).equals(sent)).toBe(true);
    expect((await imageSizes(db, [image.id, "0".repeat(20)])).get(image.id)).toEqual({ width: 1179, height: 2556 });
    expect(await readImage(db, "0".repeat(20))).toBeNull();
  });

  test("a large one comes back whole, though it is read a piece at a time", async () => {
    for (const extra of [0, 1, 300_000]) {
      const sent = Buffer.concat([png(9, 9), Buffer.alloc(2 * 256 * 1024 - png(9, 9).byteLength + extra, `piece ${extra} `)]);
      const { id } = await addImage(db, sent);
      const pieces: Uint8Array[] = [];
      await (await readImage(db, id))!.data.pipeTo(new WritableStream({ write: (piece) => void pieces.push(piece) }));
      expect(pieces.length).toBe(extra === 0 ? 2 : extra === 1 ? 3 : 4);
      expect(Buffer.concat(pieces).equals(sent)).toBe(true);
    }
  });

  test("the same image sent again is the same image", async () => {
    const first = await addImage(db, gif(320, 200), "One thread");
    const again = await addImage(db, gif(320, 200), "Another");
    expect(again.id).toBe(first.id);
    const rows = await db.query<{ added_by: string }>("select added_by from images where id = $1", [first.id]);
    expect(rows).toEqual([{ added_by: "One thread" }]);
  });

  test("a photo taken with the phone on its side has the size it is seen at", async () => {
    expect(await addImage(db, jpeg(400, 300, 1))).toMatchObject({ name: "JPEG", width: 400, height: 300 });
    expect(await addImage(db, jpeg(400, 300, 6))).toMatchObject({ width: 300, height: 400 });
  });

  test("what is not an image a browser can show safely is turned away", async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><script>alert(1)</script></svg>');
    for (const data of [svg, Buffer.from("<html></html>"), Buffer.from("BM" + "\0".repeat(60)), Buffer.from("shot.png")]) {
      await expect(addImage(db, data)).rejects.toThrow("Send a PNG, JPEG, GIF or WebP file");
    }
    await expect(addImage(db, png(0, 10))).rejects.toThrow(UserError);
    await expect(addImage(db, Buffer.alloc(0))).rejects.toThrow("Nothing was sent");
    await expect(addImage(db, Buffer.concat([png(10, 10), Buffer.alloc(MAX_IMAGE_BYTES)]))).rejects.toThrow("over the 10 MB");
  });
});

describe("the images a doc names", () => {
  const id = "0123456789abcdef0123";

  test("are found by their address", () => {
    expect(imageId(imagePath(id))).toBe(id);
    for (const other of [`/image/${id}0`, "/image/shot.png", `https://example.com/image/${id}`, ""]) expect(imageId(other)).toBeNull();
    expect(imageIds(`![a](/image/${id}) and ![b][x], again /image/${id}\n\n[x]: /image/${"a".repeat(20)} "b"\n\n/image/${id}ff`)).toEqual([id, "a".repeat(20)]);
  });

  test("a thread is told which of them do not show, and where", async () => {
    const { id: here } = await addImage(db, png(20, 10));
    expect(await imageReport(db, "No images, and `![code](shot.png)` is code.")).toBeNull();
    expect(await imageReport(db, `![Here](/image/${here})`)).toBe("Its image shows.");
    expect(await imageReport(db, `![Here](/image/${here}) ![Away](https://example.com/a.png)`)).toBe("All 2 of its images show.");
    const report = await imageReport(db, `![Here](/image/${here})\n\n![Gone](/image/${id})\n\n- ![Mine](/tmp/shot.png)`);
    expect(report).toContain(`The image on line 3 does not show: there is no image /image/${id} here. Call image`);
    expect(report).toContain('The image on line 5 does not show: the screen cannot open "/tmp/shot.png". Call image');
    expect(report).not.toContain("line 1");
    // An image may give its address elsewhere in the doc.
    expect(await imageReport(db, `![Here][shot]\n\n[shot]: /image/${here}`)).toBe("Its image shows.");
    expect(await imageReport(db, `![Here](/image/${here})\n\n![Gone][shot]\n\n[shot]: /image/${id}`)).toContain("The image on line 3 does not show: there is no image");
  });
});

describe("an image on the page", () => {
  const id = "0123456789abcdef0123";
  const html = async (markdown: string, size?: { width: number; height: number }) =>
    renderToStaticMarkup(await Markdown({ children: markdown, images: new Map(size ? [[id, size]] : []) }));

  test("has room left for it, and opens whole", async () => {
    const page = await html(`![The Week desk](/image/${id})`, { width: 1440, height: 640 });
    expect(page).toContain(`<a class="image" href="/image/${id}" style="--w:1440;--h:640" target="_blank"`);
    expect(page).toMatch(/<img[^>]*width="1440" height="640"[^>]*style="--w:1440;--h:640"/);
    expect(page).toContain('alt="The Week desk"');
  });

  test("stands beside the others in a paragraph of nothing but images", async () => {
    const one = `![Phone](/image/${id})`;
    const size = { width: 390, height: 844 };
    expect(await html(`${one} ${one}\n${one}`, size)).toContain('<p class="images">');
    expect(await html(`${one} [${one}](https://example.com)`, size)).toContain('<p class="images">');
    expect(renderToStaticMarkup(await Markdown({ children: `${one} ${one}`, images: new Map([[id, size]]), found: 1 }))).toMatch(/<p class="images"><span id="[^"]+"><\/span><a /);
    expect(await html(one, size)).not.toContain('class="images"');
    expect(await html(`${one} and ${one}`, size)).not.toContain('class="images"');
  });

  test("a link around it stays the only link", async () => {
    const image = `![Mock](/image/${id})`;
    const named = `\n\n[mock]: https://example.com/mock\n[shot]: /image/${id}`;
    for (const link of [`[${image}](https://example.com/mock)`, `[${image}][mock]`, "[![Mock][shot]](https://example.com/mock)", `[**${image}** the mock](https://example.com/mock)`]) {
      const linked = await html(link + named, { width: 10, height: 10 });
      expect(linked.match(/<a /g)).toHaveLength(1);
      expect(linked.match(/<img /g)).toHaveLength(1);
      expect(linked).toContain('href="https://example.com/mock"');
    }
  });

  test("its title is its tooltip, but in a link to a pull request, which has a card there", async () => {
    const image = `![Mock](/image/${id} "The Week desk")`;
    const size = { width: 10, height: 10 };
    for (const other of [image, `[${image}](https://example.com/mock)`]) {
      expect(await html(other, size)).toContain('title="The Week desk"');
      expect(await html(other, size)).not.toContain("aria-description");
    }
    const inPull = await html(`[${image}](https://github.com/acme/api/pull/7)`, size);
    expect(inPull).toContain('data-pull="acme/api#7"');
    expect(inPull).toContain('aria-description="The Week desk"');
    expect(inPull).not.toContain("title=");
    expect(await html(`[![Mock](/image/${id})](https://github.com/acme/api/pull/7)`, size)).not.toContain("aria-description");
  });

  test("one that is not here says so, and one at an outside address is left to the browser", async () => {
    expect(await html(`![Gone](/image/${id})`)).toContain("Gone (this image is not in Backboard)");
    expect(await html("![Mine](/tmp/shot.png)")).not.toContain("<img");
    expect(await html("![Written out](data:image/png;base64,AAAA)")).not.toContain("<img");
    expect(await html("![Away](https://example.com/a.png)")).toContain('src="https://example.com/a.png"');
  });
});

describe("a pass", () => {
  const show = (token: string) => new Request("https://backboard.example.com/image", { method: "POST", headers: { authorization: `Bearer ${token}` } });

  test("opens the images until it ends, and says who asked for it", () => {
    const now = Date.now();
    const pass = newPass("image", "A thread", ENV, now)!;
    expect(readPass("image", show(pass), ENV, now + PASS_MINUTES * 60_000 - 1)?.by).toBe("A thread");
    expect(readPass("image", show(pass), ENV, now + PASS_MINUTES * 60_000)).toBeNull();
    expect(readPass("image", new Request("https://backboard.example.com/image"), ENV)).toBeNull();
  });

  test("ends with the connector's token, and there is none without one", () => {
    const pass = newPass("image", null, ENV)!;
    expect(readPass("image", show(pass), { BACKBOARD_CONNECTOR_TOKEN: "another-token-that-is-long-enough" })).toBeNull();
    expect(readPass("image", show(pass), { BACKBOARD_CONNECTOR_TOKEN: `another-token-that-is-long-enough, ${TOKEN}` })).not.toBeNull();
    expect(newPass("image", null, {})).toBeNull();
    expect(readPass("image", show(pass), {})).toBeNull();
  });

  test("opens what it was given for and nothing else", () => {
    expect(readPass("doc", show(newPass("image", null, ENV)!), ENV)).toBeNull();
    expect(readPass("image", show(newPass("doc", null, ENV)!), ENV)).toBeNull();
    expect(readPass("doc", show(newPass("doc", "A thread", ENV)!), ENV)?.by).toBe("A thread");
  });

  test("nothing else opens the images: not an altered pass, the connector's own token, or a sign-in signed with it", () => {
    const [payload, signature] = newPass("image", null, ENV)!.split(".");
    const longer = Buffer.from(JSON.stringify({ by: null, expires: Date.now() * 2 })).toString("base64url");
    for (const token of [`${longer}.${signature}`, `${payload}.`, payload, TOKEN, signSession(newSession("someone"), TOKEN)]) {
      expect(readPass("image", show(token), ENV)).toBeNull();
    }
  });
});
