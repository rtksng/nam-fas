import "server-only";

import { PayloadTooLargeError } from "@/lib/errors";

const BODY_TOO_LARGE = "Request body is too large.";

/**
 * Reads a whole request (or response) body, but stops with 413 as soon as more than `maxBytes` arrive:
 * Content-Length is only a claim (chunked bodies have none), so the limit applies to the bytes received.
 */
export async function readBodyBytes(
  source: Pick<Request, "headers" | "body">,
  maxBytes: number,
): Promise<Uint8Array<ArrayBuffer>> {
  const declaredLength = Number(source.headers.get("content-length") ?? "0");
  if (declaredLength > maxBytes) throw new PayloadTooLargeError(BODY_TOO_LARGE);
  if (!source.body) return new Uint8Array(0);
  const reader = source.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new PayloadTooLargeError(BODY_TOO_LARGE);
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}
