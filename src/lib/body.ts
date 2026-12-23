/**
 * The bytes of a request's body, or null once it is longer than `max` bytes. It is counted as it
 * arrives and let go at the limit, because a request may give a wrong length or none.
 */
export async function bytesWithin(request: Request, max: number): Promise<Buffer | null> {
  if (Number(request.headers.get("content-length") ?? 0) > max) return null;
  if (!request.body) return Buffer.alloc(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks);
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
}

/** The body of a request as text, or null once it is longer than `max` bytes. */
export async function bodyWithin(request: Request, max: number): Promise<string | null> {
  return (await bytesWithin(request, max))?.toString("utf8") ?? null;
}
