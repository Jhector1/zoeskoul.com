/**
 * Collect only a bounded number of raw request or response bytes. Webhook signatures
 * require the original bytes, so do not decode before verification.
 * `null` indicates a payload larger than the allowed limit.
 * Content-Length is only an early rejection hint: the stream is always bounded.
 * Consumers that already enforce their own header semantics may skip the hint.
 * A failed stream read rejects; a failed cancellation does not mask a size refusal.
 */
export async function readBoundedRequestBody(
  request: Pick<Request, "headers" | "body">,
  maxBytes: number,
  options: Readonly<{ ignoreContentLength?: boolean }> = {},
): Promise<Uint8Array | null> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) {
    throw new RangeError("Invalid request body limit.");
  }

  const declaredLength = request.headers.get("content-length");
  if (
    !options.ignoreContentLength &&
    declaredLength &&
    /^\d+$/.test(declaredLength) &&
    Number(declaredLength) > maxBytes
  ) {
    return null;
  }

  if (!request.body) {
    return new Uint8Array(0);
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
  }

  const result = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}
