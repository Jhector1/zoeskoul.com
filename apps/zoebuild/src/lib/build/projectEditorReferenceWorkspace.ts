import type {WorkspaceStateV2} from "@zoeskoul/learner-workspace/ide/types";
import type {ManagedBinaryCommittedRead,ManagedBinaryLegacyRead} from "./managedBinaryCommit";
import type {ManagedBinaryScope} from "./managedBinaryRevision";
import {projectVerifiedManagedBinaryWorkspace} from "./managedBinaryWorkspace";
import {EDITOR_REFERENCE_WORKSPACE_FORMAT} from "./editorReferenceWorkspaceFormat";
import {assertEditorReferenceWorkspace,type EditorReferenceWorkspace} from "./editorReferenceWorkspace";

/** Keep one projection of the saved authority for browser, preview and read-only
 * source consumers. An empty reference map is valid for legacy inline source. */
export function projectEditorReferenceWorkspace(input:Readonly<{
  scope:ManagedBinaryScope;sourceVersion:number;
  record:ManagedBinaryCommittedRead<WorkspaceStateV2>|ManagedBinaryLegacyRead<WorkspaceStateV2>;
}>):EditorReferenceWorkspace {
  if(!input.scope.ownerId||!input.scope.buildProjectId||!Number.isSafeInteger(input.sourceVersion)||input.sourceVersion<1)throw Error("MANAGED_READ_SCOPE_INVALID");
  const {record}=input;
  const projection=record.kind==="managed"?projectVerifiedManagedBinaryWorkspace({...input,revision:record.revision,stored:record.snapshot}):{
    format:EDITOR_REFERENCE_WORKSPACE_FORMAT,sourceVersion:input.sourceVersion,workspace:record.workspace,references:[],
  };
  assertEditorReferenceWorkspace(projection);
  return projection;
}
