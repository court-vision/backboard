import { currentUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { readPass } from "@/lib/pass";
import { imageId, imagePath, readImage } from "@/lib/images";

// An image of a doc, for who is signed in, and for a thread's shell with a pass.

export const dynamic = "force-dynamic";

const plain = (status: number, text: string) => new Response(text, { status, headers: { "cache-control": "no-store" } });

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!readPass("image", request) && !(await currentUser())) return plain(401, "Sign in to Backboard first.");
  const { id } = await params;
  const image = imageId(imagePath(id)) ? await readImage(await getDb(), id) : null;
  if (!image) return plain(404, "There is no such image.");
  return new Response(image.data, {
    headers: {
      "content-type": image.type,
      "content-length": String(image.bytes),
      "content-disposition": `inline; filename="${id}.${image.type.slice("image/".length)}"`,
      // An id never names other bytes, so a browser asks for an image once. Only that browser keeps it.
      "cache-control": "private, max-age=31536000, immutable",
      "cross-origin-resource-policy": "same-origin",
    },
  });
}
