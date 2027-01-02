import { bytesWithin } from "@/lib/body";
import { getDb } from "@/lib/db";
import { readPass } from "@/lib/pass";
import { addImage, imagePath, MAX_IMAGE_BYTES, tooLarge } from "@/lib/images";
import { UserError } from "@/lib/user-error";

// Where a thread's shell sends an image, with the pass the connector's image call gave it. The
// answer is the line that shows the image in a doc.

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });

export async function POST(request: Request) {
  // Before the body is read, so nobody without a pass can make this hold an image.
  const pass = readPass("image", request);
  if (!pass) return json({ error: "The pass is missing or has ended. Call image on the Backboard connector for a new one." }, 401);
  const data = await bytesWithin(request, MAX_IMAGE_BYTES);
  if (data === null) return json({ error: tooLarge }, 413);
  try {
    const { id, name, width, height, bytes } = await addImage(await getDb(), data, pass.by);
    return json({ markdown: `![What it shows](${imagePath(id)})`, kind: name, width, height, bytes });
  } catch (error) {
    if (error instanceof UserError) return json({ error: error.message }, 400);
    throw error;
  }
}
