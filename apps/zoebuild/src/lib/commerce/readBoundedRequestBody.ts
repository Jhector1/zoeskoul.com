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
  options: Readonly<{ ignoreContentLength?: boolean; signal?: AbortSignal }> = {},
): Promise<Uint8Array | null> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) {
    throw new RangeError("Invalid request body limit.");
  }

  const signal=options.signal;
  signal?.throwIfAborted();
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
  // Cancel the pending read itself. A custom underlying source may never
  // settle its cancel callback; that must not hold the request open.
  const onAbort=()=>{void reader.cancel(signal?.reason).catch(()=>undefined);};
  signal?.addEventListener("abort",onAbort,{once:true});
  try {
    if(signal?.aborted)onAbort();
    signal?.throwIfAborted();
    for (;;) {
      const { done, value } = await reader.read();
      signal?.throwIfAborted();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        const cancelled=reader.cancel().catch(() => undefined);
        if(!signal)await cancelled;
        return null;
      }
      chunks.push(value);
    }
  } catch (error) {
    const cancelled=reader.cancel().catch(() => undefined);
    if(!signal)await cancelled;
    throw error;
  } finally {
    signal?.removeEventListener("abort",onAbort);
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
