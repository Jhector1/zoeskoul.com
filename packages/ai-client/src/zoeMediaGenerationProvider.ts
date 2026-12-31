/** Internal provider boundary, not a browser DTO or an authorization grant.
 * The future job owner MUST authorize the project, reserve credits, persist a
 * dispatch attempt, and validate/import the output through existing media code.
 * No provider call is performed by importing this module. */
export type ZoeMediaReference = Readonly<{
  mimeType: "image/png" | "image/jpeg" | "image/webp";
  bytes: Uint8Array;
}>;
export type ZoeImageGenerationRequest = Readonly<{
  kind: "image";
  prompt: string;
  aspectRatio: "1:1" | "3:2" | "2:3";
  quality: "low" | "medium" | "high";
  background: "opaque" | "transparent";
  reference?: ZoeMediaReference;
}>;
export type ZoeVideoGenerationRequest = Readonly<{
  kind: "video";
  prompt: string;
  aspectRatio: "16:9" | "9:16";
  durationSeconds: 5 | 10;
  resolution: "360p" | "720p";
  reference?: ZoeMediaReference;
}>;
export type ZoeGeneratedMedia = Readonly<{
  mimeType: "image/png" | "video/mp4";
  bytes: Uint8Array;
}>;
import type {VideoFailureCode} from "./zoeVideoFailure";

export type ZoeMediaProviderResult =
  | Readonly<{state: "completed"; media: ZoeGeneratedMedia; usage: unknown; providerEvidence?: Readonly<{provider:"openai"|"gemini"; model:string; responseId:string}>}>
  | Readonly<{state: "pending"; providerJobId: string}>
  | Readonly<{state: "failed"; reason: VideoFailureCode; providerJobId?: string}>;
export interface ZoeMediaGenerationProvider<Request extends ZoeImageGenerationRequest | ZoeVideoGenerationRequest> {
  readonly providerId: string;
  readonly model: string;
  start(request: Request, signal?: AbortSignal): Promise<ZoeMediaProviderResult>;
  /** Only a durable, owner-authorized job may supply a provider job ID. */
  poll?(providerJobId: string, signal?: AbortSignal, onCompleted?:()=>Promise<void>,leaseId?:string): Promise<ZoeMediaProviderResult>;
}
export class ZoeMediaProviderError extends Error {
  constructor(readonly code: "MEDIA_INVALID_REQUEST" | "MEDIA_PROVIDER_NOT_CONFIGURED" |
    "MEDIA_PROVIDER_REJECTED" | "MEDIA_PROVIDER_OUTCOME_UNKNOWN" | "MEDIA_INVALID_OUTPUT") {
    super(code);
    this.name = "ZoeMediaProviderError";
  }
}
