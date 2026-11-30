import { BuildExecutorContractError, decodeDetachedWorkerFrame,
  type ProductionBuildJobRequestV1 } from "@zoeskoul/build-executor-contracts";
import { resolveDetachedTanstackBuildSource } from "./tanstackDetachedMedia.js";
import { generalWorkerVerificationEnabled, WORKER_REFERENCE_PROJECT } from "./tanstackWorkerRuntimePolicy.js";

/** The existing global service-secret middleware runs before the raw body
 * reader. This extra gate excludes Learning, reference fixtures and non-user actors. */
export function detachedWorkerAdmissionAllowed(actor: unknown): boolean {
  return process.env.ZOEBUILD_DETACHED_MEDIA_WORKER_ENABLED === "true" &&
    generalWorkerVerificationEnabled() && typeof actor === "string" && /^u:[a-f0-9]{64}$/.test(actor);
}

export async function resolveWorkerCandidateFrame(frame: Uint8Array, actor: unknown): Promise<ProductionBuildJobRequestV1> {
  if (!detachedWorkerAdmissionAllowed(actor)) throw new BuildExecutorContractError("Detached Worker admission refused.");
  const decoded = decodeDetachedWorkerFrame(frame);
  if (decoded.request.buildProjectId === WORKER_REFERENCE_PROJECT)
    throw new BuildExecutorContractError("Detached Worker reference fixture refused.");
  const byPath = new Map(decoded.request.binaryManifest.map((file,i)=>[file.path,decoded.binary[i]!] as const));
  return resolveDetachedTanstackBuildSource(decoded.request,async (_source,file)=>{
    const bytes = byPath.get(file.path);
    if (!bytes) throw new BuildExecutorContractError("Detached Worker binary is missing.");
    return bytes;
  });
}
