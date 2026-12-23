import type {WorkspaceStateV2} from "@zoeskoul/learner-workspace/ide/types";
import {fetchAuthoritativeCurrentBuildProject} from "./fetchAuthoritativeAppliedProject";

/** Exact source identity, ignoring only editor view/timestamps. No mutation/retry. */
export function sameSubmittedSource(a:WorkspaceStateV2,b:WorkspaceStateV2):boolean {
  if(a.language!==b.language||a.stdin!==b.stdin||a.entryFileId!==b.entryFileId||a.nodes.length!==b.nodes.length)return false;
  const nodes=new Map(b.nodes.map(n=>[n.id,n]));
  if(nodes.size!==b.nodes.length||new Set(a.nodes.map(n=>n.id)).size!==a.nodes.length)return false;
  return a.nodes.every(n=>{
    const other=nodes.get(n.id);
    if(!other||other.kind!==n.kind||other.name!==n.name||other.parentId!==n.parentId)return false;
    if(n.kind!=="file"||other.kind!=="file")return true;
    if(n.content!==other.content)return false;
    const x=n.binary,y=other.binary;
    return x&&y?x.encoding===y.encoding&&x.mimeType===y.mimeType&&x.sizeBytes===y.sizeBytes&&x.checksum===y.checksum&&x.data===y.data:!x&&!y;
  });
}
export async function reconcileSubmittedSource(input:{buildProjectId:string;codeProjectId:string;baseVersion:number;submitted:WorkspaceStateV2;fetchImpl?:typeof fetch}):Promise<{kind:"confirmed"|"conflict"|"unconfirmed";sourceVersion:number}> {
  const current=await fetchAuthoritativeCurrentBuildProject(input);
  if(current.codeProjectId!==input.codeProjectId||current.sourceVersion<input.baseVersion)throw Error("Saved source identity changed");
  if(current.sourceVersion<=input.baseVersion+1&&sameSubmittedSource(input.submitted,current.workspace))return {kind:"confirmed",sourceVersion:current.sourceVersion};
  return {kind:current.sourceVersion>input.baseVersion?"conflict":"unconfirmed",sourceVersion:current.sourceVersion};
}
