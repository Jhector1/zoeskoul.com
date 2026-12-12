export type CandidateCommerceAuthorityFailureStage="scope"|"credential-preparation"|"grant-admission"|"grant-finalization"|"grant-cleanup";
/** Closed operator diagnostic; no provider error text, credential or source. */
export class CandidateCommerceAuthorityError extends Error {
 constructor(readonly stage:CandidateCommerceAuthorityFailureStage){super("CANDIDATE_COMMERCE_AUTHORITY_UNAVAILABLE");this.name="CandidateCommerceAuthorityError";}
}
