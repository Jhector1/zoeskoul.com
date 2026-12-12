type Environment = Readonly<Record<string, string | undefined>>;

/** The general lane uses funded plans and reviewed prices. A local operator
 * quote never carries over when this lane is selected. */
export function generalCreditMediaEnabled(env: Environment = process.env): boolean {
  void env;
  return true;
}
import {managedBinaryWriteLane} from "./managedBinaryPrismaPolicy";


export function generalNativeMediaPlacementEnabled(buildProjectId: string, env: Environment = process.env): boolean {
  return generalCreditMediaEnabled(env) && managedBinaryWriteLane(buildProjectId,env)==="general";
}
