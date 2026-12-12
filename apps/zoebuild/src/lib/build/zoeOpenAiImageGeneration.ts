import "server-only";
import { Buffer } from "node:buffer";
import { ZoeMediaProviderError, type ZoeImageGenerationRequest,
  type ZoeMediaGenerationProvider, type ZoeMediaProviderResult,
  type ZoeMediaReference } from "./zoeMediaGenerationProvider";

// Initial bounded pilot model; this is an API compatibility allowlist, NOT a
// reviewed price or production approval. There is deliberately no fallback.
export const ZOE_OPENAI_IMAGE_MODEL = "gpt-image-2.5-flare-2026-09-08";
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_RESPONSE_BYTES = Math.ceil(MAX_IMAGE_BYTES / 3) * 4 + 65536;
const SIZES = {"1:1": "1024x1024", "3:2": "1536x1024", "2:3": "1024x1536"} as const;
const PNG_SIGNATURE = Buffer.from([137,80,78,71,13,10,26,10]);
function invalidRequest(): never { throw new ZoeMediaProviderError("MEDIA_INVALID_REQUEST"); }
function invalidOutput(): never { throw new ZoeMediaProviderError("MEDIA_INVALID_OUTPUT"); }
function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}
function hasPngHeader(bytes: Buffer) {
  return bytes.length >= 33 && bytes.subarray(0,8).equals(PNG_SIGNATURE) &&
    bytes.readUInt32BE(8) === 13 && bytes.toString("ascii",12,16) === "IHDR";
}
function referenceExtension(reference: ZoeMediaReference) {
  if (!reference || !(reference.bytes instanceof Uint8Array) ||
      reference.bytes.byteLength < 12 || reference.bytes.byteLength > MAX_IMAGE_BYTES) invalidRequest();
  const b = Buffer.from(reference.bytes);
  if (reference.mimeType === "image/png" && hasPngHeader(b)) return "png";
  if (reference.mimeType === "image/jpeg" && b[0] === 255 && b[1] === 216 && b[2] === 255) return "jpg";
  if (reference.mimeType === "image/webp" && b.toString("ascii",0,4) === "RIFF" &&
      b.toString("ascii",8,12) === "WEBP") return "webp";
  return invalidRequest();
}
async function readBoundedJson(response: Response): Promise<unknown> {
  const length = response.headers.get("content-length");
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > MAX_RESPONSE_BYTES)) {
    await response.body?.cancel().catch(() => undefined);
    invalidOutput();
  }
  if (!response.body) invalidOutput();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      total += next.value.byteLength;
      if (total > MAX_RESPONSE_BYTES) {
        await reader.cancel().catch(() => undefined);
        invalidOutput();
      }
      chunks.push(next.value);
    }
    try { return JSON.parse(Buffer.concat(chunks,total).toString("utf8")) as unknown; }
    catch { return invalidOutput(); }
  } finally { reader.releaseLock(); }
}
function decodeImage(payload: unknown, size: string): ZoeMediaProviderResult {
  if (!isRecord(payload) || !Array.isArray(payload.data) || payload.data.length !== 1 ||
      !isRecord(payload.data[0])) invalidOutput();
  const encoded = payload.data[0].b64_json;
  if (typeof encoded !== "string" || !encoded.length || encoded.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4 ||
      encoded.length % 4 !== 0 || /[^A-Za-z0-9+/=]/.test(encoded)) invalidOutput();
  const bytes = Buffer.from(encoded,"base64");
  if (bytes.length > MAX_IMAGE_BYTES || bytes.toString("base64") !== encoded || !hasPngHeader(bytes)) invalidOutput();
  const [width,height] = size.split("x").map(Number);
  if (bytes.readUInt32BE(16) !== width || bytes.readUInt32BE(20) !== height) invalidOutput();
  // Header checks are not full image validation; the existing asset importer
  // must still validate actual bytes, MIME, dimensions and storage limits.
  return {state:"completed",media:{mimeType:"image/png",bytes},usage:payload.usage};
}

/** Transport only. No HTTP route, worker, environment toggle or automatic
 * retry. Call only after durable dispatch and credit reservation are wired.
 * A timeout or malformed response may still have incurred provider charges. */
export function createZoeOpenAiImageProvider(config: Readonly<{
  apiKey: string;
  model: string;
  fetchImpl?: typeof fetch;
}>): ZoeMediaGenerationProvider<ZoeImageGenerationRequest> {
  if (typeof config.apiKey !== "string" || !config.apiKey.trim() || /[\r\n]/.test(config.apiKey) ||
      config.model !== ZOE_OPENAI_IMAGE_MODEL) throw new ZoeMediaProviderError("MEDIA_PROVIDER_NOT_CONFIGURED");
  const transport = config.fetchImpl ?? fetch;
  return {providerId:"openai",model:config.model,async start(request,signal) {
    if (!request || request.kind !== "image" || typeof request.prompt !== "string" ||
        !request.prompt.trim() || request.prompt.length > 4000 ||
        !Object.prototype.hasOwnProperty.call(SIZES,request.aspectRatio) ||
        !["low","medium","high"].includes(request.quality) ||
        !["opaque","transparent"].includes(request.background) || signal?.aborted) invalidRequest();
    const size = SIZES[request.aspectRatio];
    const bodyFields = {model:config.model,prompt:request.prompt,size,quality:request.quality,
      background:request.background,output_format:"png",n:1,moderation:"auto"};
    const headers: Record<string,string> = {Authorization:`Bearer ${config.apiKey}`};
    let body: BodyInit;
    let endpoint = "https://api.openai.com/v1/images/generations";
    if (request.reference !== undefined) {
      const ext = referenceExtension(request.reference);
      const form = new FormData();
      for (const [key,value] of Object.entries(bodyFields)) form.set(key,String(value));
      form.append("image[]",new Blob([Uint8Array.from(request.reference.bytes)],
        {type:request.reference.mimeType}),`reference.${ext}`);
      body = form;
      endpoint = "https://api.openai.com/v1/images/edits";
    } else {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(bodyFields);
    }
    const timeout = AbortSignal.timeout(180_000);
    const deadline = signal ? AbortSignal.any([signal,timeout]) : timeout;
    try {
      const response = await transport(endpoint,{method:"POST",headers,body,signal:deadline,redirect:"error"});
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        // A non-2xx is not a proof of no charge. The job owner reconciles all
        // post-dispatch errors before another billable attempt is permitted.
        throw new ZoeMediaProviderError(response.status >= 400 && response.status < 500
          ? "MEDIA_PROVIDER_REJECTED" : "MEDIA_PROVIDER_OUTCOME_UNKNOWN");
      }
      const result=decodeImage(await readBoundedJson(response),size);
      // The original HTTPS request ID is the Images API response identity.
      // Missing/malformed identity does not break the operator pilot, but a
      // credit-funded settlement must refuse to invent a provider receipt.
      const responseId=response.headers.get("x-request-id");
      return result.state==="completed" && responseId && /^[A-Za-z0-9][A-Za-z0-9._:/#-]{0,159}$/.test(responseId)
        ? {...result,providerEvidence:{provider:"openai",model:config.model,responseId}} : result;
    } catch (error) {
      if (error instanceof ZoeMediaProviderError) throw error;
      // Never expose a raw provider response, URL, prompt, key or exception.
      throw new ZoeMediaProviderError("MEDIA_PROVIDER_OUTCOME_UNKNOWN");
    }
  }};
}
