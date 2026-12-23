import type {WorkspaceStateV2} from "@zoeskoul/learner-workspace/ide/types";
import {fetchAuthoritativeEditorReferenceWorkspace} from "./fetchAuthoritativeAppliedProject";
import type {EditorReferenceWorkspace} from "./editorReferenceWorkspace";
import {decodeWorkspaceBinaryBytes} from "@zoeskoul/learner-workspace/lib/ide/workspaceFileContent";
import {sameRetainedBinary,type RetainedBinaryReference} from "./retainedBinarySourceTransport";
import type {BinaryFileContent} from "@zoeskoul/learner-workspace/ide/types";

/** Exact source identity, ignoring only editor view/timestamps. No mutation/retry. */
function sameSourceNodes(a:WorkspaceStateV2,b:WorkspaceStateV2,compareBinary:(id:string,x:BinaryFileContent|undefined,y:BinaryFileContent|undefined)=>boolean):boolean {
  if(a.language!==b.language||a.stdin!==b.stdin||a.entryFileId!==b.entryFileId||a.nodes.length!==b.nodes.length)return false;
  const nodes=new Map(b.nodes.map(n=>[n.id,n]));
  if(nodes.size!==b.nodes.length||new Set(a.nodes.map(n=>n.id)).size!==a.nodes.length)return false;
  return a.nodes.every(n=>{
    const other=nodes.get(n.id);
    if(!other||other.kind!==n.kind||other.name!==n.name||other.parentId!==n.parentId)return false;
    if(n.kind!=="file"||other.kind!=="file")return true;
    if(n.content!==other.content)return false;
    const x=n.binary,y=other.binary;
    return compareBinary(n.id,x,y);
  });
}
const sameInlineBinary=(x:BinaryFileContent|undefined,y:BinaryFileContent|undefined)=>!x&&!y||sameRetainedBinary(x,y);
export function sameSubmittedSource(a:WorkspaceStateV2,b:WorkspaceStateV2):boolean {
  return sameSourceNodes(a,b,(_id,x,y)=>sameInlineBinary(x,y));
}

/** Compare the original submitted bytes against the immutable digest, not
 * against an untrusted checksum label. Runs only on ambiguous save outcomes.
 * Decode one file at a time; no R2 reads or second hydrated response. */
async function submittedBinaryDigest(binary:BinaryFileContent):Promise<string|null>{
  if(binary.encoding!=="base64")return null;
  let bytes:Uint8Array<ArrayBuffer>;
  try{bytes=decodeWorkspaceBinaryBytes(binary.data,binary.sizeBytes,true);}catch{return null;}
  const digest=await crypto.subtle.digest("SHA-256",bytes.buffer);
  return `sha256:${Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,"0")).join("")}`;
}
export async function sameSubmittedReferenceSource(submitted:WorkspaceStateV2,editor:EditorReferenceWorkspace,retained:readonly RetainedBinaryReference[]=[]):Promise<boolean>{
  const refs=new Map(editor.references.map(ref=>[ref.nodeId,ref]));
  if(refs.size!==editor.references.length)return false;
  const submittedRefs=new Map(retained.map(ref=>[ref.nodeId,ref]));
  if(submittedRefs.size!==retained.length)return false;
  let matched=0;
  const pending:{binary:BinaryFileContent;checksum:string}[]=[];
  if(!sameSourceNodes(submitted,editor.workspace,(id,x,y)=>{
    const ref=refs.get(id);
    if(!ref)return (!!x||!submittedRefs.has(id))&&sameInlineBinary(x,y);
    if(!x){const previous=submittedRefs.get(id);if(!previous||y||previous.mimeType!==ref.mimeType||previous.sizeBytes!==ref.sizeBytes||previous.checksum!==ref.checksum)return false;matched++;return true;}
    if(y||x.encoding!=="base64"||x.mimeType!==ref.mimeType||x.sizeBytes!==ref.sizeBytes||x.checksum!==ref.checksum)return false;
    pending.push({binary:x,checksum:ref.checksum});return true;
  })||pending.length+matched!==refs.size)return false;
  for(const item of pending)if(await submittedBinaryDigest(item.binary)!==item.checksum)return false;
  return true;
}
export async function reconcileSubmittedSource(input:{buildProjectId:string;codeProjectId:string;baseVersion:number;submitted:WorkspaceStateV2;retained?:readonly RetainedBinaryReference[];fetchImpl?:typeof fetch}):Promise<{kind:"confirmed"|"conflict"|"unconfirmed";sourceVersion:number}> {
  const current=await fetchAuthoritativeEditorReferenceWorkspace(input);
  const {sourceVersion}=current.editor;
  if(current.codeProjectId!==input.codeProjectId||sourceVersion<input.baseVersion)throw Error("Saved source identity changed");
  if(sourceVersion<=input.baseVersion+1&&await sameSubmittedReferenceSource(input.submitted,current.editor,input.retained))return {kind:"confirmed",sourceVersion};
  return {kind:sourceVersion>input.baseVersion?"conflict":"unconfirmed",sourceVersion};
}
