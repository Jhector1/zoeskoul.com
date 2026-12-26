import type { ZoeSavedRevisionDiagnostic } from "./zoeSavedRevisionDiagnostic";

export type ZoeAppliedRevision = Readonly<{
  projectId:string; sourceVersion:number; previousSavedVersion:number; activeSavedVersion:number;
  editedPaths:readonly string[];
  repairClosed?:boolean;
}>;
export type ZoeUndoScope = Readonly<{projectId:string; sourceVersion:number; activeSavedVersion:number; target:number}>;

export function matchesZoeAppliedRevision(applied:ZoeAppliedRevision | null, projectId:string,
  sourceVersion:number, activeSavedVersion:number | null | undefined) {
  return applied !== null && applied.projectId===projectId && applied.sourceVersion===sourceVersion &&
    applied.activeSavedVersion===activeSavedVersion && applied.previousSavedVersion!==activeSavedVersion;
}

/** Presentation identity only. Dismissing this notice never closes repair,
 * changes source or removes the durable revision/history receipt. */
export function zoeSavedEditNoticeKey(applied:ZoeAppliedRevision|null,projectId:string,sourceVersion:number,activeSavedVersion:number|null|undefined):string|null {
  if(!applied||!matchesZoeAppliedRevision(applied,projectId,sourceVersion,activeSavedVersion))return null;
  return JSON.stringify([applied.projectId,applied.sourceVersion,applied.activeSavedVersion,applied.previousSavedVersion]);
}

export function canPrepareZoeRepair(input:{applied:ZoeAppliedRevision|null; diagnostic:ZoeSavedRevisionDiagnostic|null;
  projectId:string;sourceVersion:number;activeSavedVersion:number|null|undefined; blocked:boolean; attempted:boolean}) {
  return !input.blocked && !input.attempted && matchesZoeAppliedRevision(input.applied,input.projectId,input.sourceVersion,input.activeSavedVersion) &&
    Boolean(input.applied?.editedPaths.length) && !input.applied?.repairClosed && input.diagnostic?.projectId===input.projectId &&
    input.diagnostic.version===input.sourceVersion && input.diagnostic.state==="failed" &&
    input.diagnostic.reason==="runner-build-rejected";
}

export function hasZoeScopedCompilerEvidence(diagnostic:ZoeSavedRevisionDiagnostic|null, applied:ZoeAppliedRevision) {
  return diagnostic?.projectId===applied.projectId && diagnostic.version===applied.sourceVersion &&
    diagnostic.state==="failed" && diagnostic.reason==="runner-build-rejected" &&
    Boolean(diagnostic.compilerLocations?.length && diagnostic.compilerLocations.every(location=>applied.editedPaths.includes(location.path)));
}

/** Limit the proposal to the already-applied files. The existing server policy,
 * review, before-hash validation and CAS remain authoritative. */
export function isScopedZoeRepair(proposal:{baseVersion:number;edits:readonly {path:string;create?:boolean}[]}, applied:ZoeAppliedRevision) {
  return proposal.baseVersion===applied.sourceVersion && proposal.edits.length>0 &&
    proposal.edits.length<=applied.editedPaths.length &&
    new Set(proposal.edits.map(edit=>edit.path)).size===proposal.edits.length &&
    proposal.edits.every(edit=>edit.create!==true && applied.editedPaths.includes(edit.path));
}

export function matchesZoeUndo(scope:ZoeUndoScope, current:{projectId:string;sourceVersion:number;activeSavedVersion:number|null}) {
  return scope.projectId===current.projectId && scope.sourceVersion===current.sourceVersion &&
    scope.activeSavedVersion===current.activeSavedVersion && scope.target!==current.activeSavedVersion &&
    Number.isSafeInteger(scope.target) && scope.target>0 && scope.target<=scope.sourceVersion;
}
