import { createHash } from "node:crypto";

import { disableTypes, imageSize, types } from "image-size";
import type { Definition } from "mdast";
import { visit } from "unist-util-visit";

import type { Db } from "./db";
import { docTree } from "./diagrams";
import { UserError } from "./user-error";

/**
 * The images docs show. Each is kept in the database whole, as it was sent, and is served to the
 * owner's browser from /image/<id>. A doc shows one the way markdown does: ![words](/image/<id>).
 */

/** The kinds a browser shows and that hold only a picture. An SVG can hold code, so it is not one of them. */
const KINDS: Record<string, { mime: string; name: string }> = {
  png: { mime: "image/png", name: "PNG" },
  jpg: { mime: "image/jpeg", name: "JPEG" },
  gif: { mime: "image/gif", name: "GIF" },
  webp: { mime: "image/webp", name: "WebP" },
};
disableTypes(types.filter((type) => !(type in KINDS)));

export const MAX_IMAGE_MB = 10;
export const MAX_IMAGE_BYTES = MAX_IMAGE_MB * 1024 * 1024;
export const IMAGE_KINDS = "PNG, JPEG, GIF or WebP";

/** What a page has to know of an image to leave room for it. */
export type Size = { width: number; height: number };
export type Stored = Size & { id: string; type: string; bytes: number };

const ID = "[0-9a-f]{20}";
const ONE = new RegExp(`^/image/(${ID})$`);
const EVERY = new RegExp(`/image/(${ID})(?![0-9a-z])`, "g");

export const imagePath = (id: string) => `/image/${id}`;

/** The id of the stored image an address names, or null when it names something else. */
export const imageId = (url: string): string | null => ONE.exec(url)?.[1] ?? null;

/** The ids of the stored images a doc may show. */
export const imageIds = (markdown: string): string[] => [...new Set([...markdown.matchAll(EVERY)].map((match) => match[1]))];

/** Whether an address leads out of Backboard, where only the browser can tell what is there. */
const outside = (url: string) => /^https?:\/\//i.test(url);

/** Whether the screen has an image to show for an address in a doc. `stored` has the images that are here. */
export function canShow(url: string, stored: { has(id: string): boolean }): boolean {
  const id = imageId(url);
  return id === null ? outside(url) : stored.has(id);
}

/** What the bytes say they are. A file's name and the type it was sent with are not asked. */
function measure(data: Buffer): Size & { mime: string; name: string } {
  let found: ReturnType<typeof imageSize> | undefined;
  try {
    found = imageSize(data);
  } catch {
    // Not an image, or one of another kind.
  }
  const kind = found?.type ? KINDS[found.type] : undefined;
  if (!found || !kind || !(found.width > 0) || !(found.height > 0)) throw new UserError(`That is not an image Backboard can show. Send a ${IMAGE_KINDS} file.`);
  // A photo taken with the phone on its side says so, and the browser turns it upright.
  const turned = (found.orientation ?? 1) >= 5;
  return { ...kind, width: turned ? found.height : found.width, height: turned ? found.width : found.height };
}

/** Keeps an image. One that is here already is kept as it is, and has the same id. */
export async function addImage(db: Db, data: Buffer, by: string | null = null): Promise<Stored & { name: string }> {
  if (data.byteLength === 0) throw new UserError("Nothing was sent. Send the file itself as the body of the request.");
  if (data.byteLength > MAX_IMAGE_BYTES) throw new UserError(tooLarge);
  const { mime, name, width, height } = measure(data);
  const id = createHash("sha256").update(data).digest("hex").slice(0, 20);
  await db.query(
    `insert into images (id, type, width, height, bytes, data, added_by)
     values ($1, $2, $3, $4, $5, $6, $7) on conflict (id) do nothing`,
    [id, mime, width, height, data.byteLength, data, by],
  );
  return { id, type: mime, name, width, height, bytes: data.byteLength };
}

export const tooLarge = `That is over the ${MAX_IMAGE_MB} MB an image may be. Send a smaller one: fewer pixels, or a shorter GIF.`;

// How much of an image is read from the database at a time. Read whole, a page of large ones would
// make the server hold all of them at once, twice over, and it does not give that memory back.
const PIECE = 256 * 1024;

/** An image, its bytes sent on as they are read. */
export async function readImage(db: Db, id: string): Promise<{ type: string; bytes: number; data: ReadableStream<Uint8Array> } | null> {
  const [image] = await db.query<{ type: string; bytes: number }>("select type, bytes from images where id = $1", [id]);
  if (!image) return null;
  let at = 0;
  const data = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const [{ piece }] = await db.query<{ piece: Uint8Array }>("select substring(data from $2 for $3) as piece from images where id = $1", [id, at + 1, PIECE]);
      controller.enqueue(piece);
      at += piece.byteLength;
      if (at >= image.bytes) controller.close();
    },
  });
  return { ...image, data };
}

/** The size of each of these images that is here. */
export async function imageSizes(db: Db, ids: string[]): Promise<Map<string, Size>> {
  if (ids.length === 0) return new Map();
  const found = await db.query<Size & { id: string }>("select id, width, height from images where id = any($1::text[])", [ids]);
  return new Map(found.map(({ id, width, height }) => [id, { width, height }]));
}

/** What a thread is told about the images in a doc it just saved, or null when the doc has none. */
export async function imageReport(db: Db, markdown: string): Promise<string | null> {
  const tree = docTree(markdown);
  // An image may name its address elsewhere in the doc, ![words][name] and [name]: address. The first one with the name counts.
  const named = new Map<string, string>();
  visit(tree, "definition", (node: Definition) => {
    if (!named.has(node.identifier)) named.set(node.identifier, node.url);
  });
  const images: { url: string; line: number }[] = [];
  visit(tree, (node) => {
    if (node.type !== "image" && node.type !== "imageReference") return;
    images.push({ url: node.type === "image" ? node.url : (named.get(node.identifier) ?? ""), line: node.position?.start.line ?? 0 });
  });
  if (images.length === 0) return null;
  const stored = await imageSizes(db, images.map(({ url }) => imageId(url)).filter((id) => id !== null));
  const missing = images.filter(({ url }) => !canShow(url, stored));
  if (missing.length === 0) return images.length === 1 ? "Its image shows." : `All ${images.length} of its images show.`;
  return missing
    .map(({ url, line }) => {
      const where = url.length > 80 ? `${url.slice(0, 80)}…` : url;
      return `The image on line ${line} does not show: ${imageId(url) ? `there is no image ${where} here` : `the screen cannot open "${where}"`}. Call image to add the file, and put the line it gives you in the doc.`;
    })
    .join("\n");
}
