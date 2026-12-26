import { resolveProductionTextOperation } from "./zoeProductionBillingGate";

export class ZoeBuildPaidEditSelectionError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "ZoeBuildPaidEditSelectionError";
  }
}

/** Selection does not reserve funds. Metering repeats the exact route check. */
export function resolveFirstReviewedPaidEditModel(occurredAt=new Date(),free=false) {
  const {candidate}=resolveProductionTextOperation(free?"freeEdit":"paidEdit",{at:occurredAt});
  return {provider:candidate.provider,model:candidate.model};
}
