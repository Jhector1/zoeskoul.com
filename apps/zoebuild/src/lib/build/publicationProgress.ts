export const PUBLICATION_PHASES = ["AUTHORIZATION","SAVED_SOURCE","HOSTNAME","PRODUCTION_BUILD","ARTIFACT_STORAGE","HOSTED_RUNTIME"] as const;
export type PublicationPhase=typeof PUBLICATION_PHASES[number];
export const PUBLICATION_PHASE_LABELS:Record<PublicationPhase,string>={AUTHORIZATION:"Checking publishing authorization",SAVED_SOURCE:"Verifying saved revision",HOSTNAME:"Preparing site address",PRODUCTION_BUILD:"Building production application",ARTIFACT_STORAGE:"Storing and verifying build artifact",HOSTED_RUNTIME:"Preparing and activating hosted runtime"};
const prefix="Hosted publication phase: ";
export const publicationPhaseSummary=(phase:PublicationPhase)=>prefix+phase;
export function readPublicationPhase(summary:unknown):PublicationPhase|null{
 return PUBLICATION_PHASES.find(phase=>summary===publicationPhaseSummary(phase))??null;
}
