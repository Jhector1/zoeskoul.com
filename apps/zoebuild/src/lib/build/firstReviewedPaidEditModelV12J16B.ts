import { resolveProductionTextOperation } from "./zoeProductionBillingGate";

export {ZoeBuildPaidEditSelectionError} from "@zoeskoul/ai-core/selectionError";

/** Selection does not reserve funds. Metering repeats the exact route check. */
export function resolveFirstReviewedPaidEditModel(occurredAt=new Date(),free=false) {
  const {candidate}=resolveProductionTextOperation(free?"freeEdit":"paidEdit",{at:occurredAt});
  return {provider:candidate.provider,model:candidate.model};
}
