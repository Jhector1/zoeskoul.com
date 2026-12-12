/** Closed, private candidate browser commerce relay. Not an application API. */
export const CANDIDATE_COMMERCE_PATH="/.well-known/zoebuild/commerce";
export const CANDIDATE_COMMERCE_MAX_BODY=16384;
export const CANDIDATE_COMMERCE_MAX_JSON=2*1024*1024;
export const CANDIDATE_COMMERCE_MAX_IMAGE=3*1024*1024;
export type CandidateCommerceFrame=Readonly<{kind:"commerce-read";bodyBase64:string}|{kind:"commerce-image";url:string}>;
export type CandidateCommerceScope=Readonly<{actorKey:string;projectId:string;sourceVersion:number;verificationId:string;snapshotSha256:string}>;
export type CandidateCommerceReply=Readonly<{status:200;contentType:string;bodyBase64:string}>;
export function hasCandidateCommerceTransport(files:readonly {path:string;content:string}[]):boolean {
 return files.some(f=>/^src\/.*\.[cm]?[jt]sx?$/.test(f.path)&&f.content.includes(CANDIDATE_COMMERCE_PATH));
}
/** Trusted project requirements can force commerce verification even when the
 * generated source omits the expected transport. Source detection can only
 * add a requirement; neither signal authorizes provider access. */
export function requiresCandidateCommerceVerification(files:readonly {path:string;content:string}[],commerceRequired:boolean):boolean {
 return commerceRequired||hasCandidateCommerceTransport(files);
}
const record=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==="object"&&!Array.isArray(v);
export function candidateCommerceImageUrl(value:unknown):string|null {
 if(typeof value!=="string"||value.length>2048||/[\x00-\x20\x7f]/.test(value))return null;
 try{const u=new URL(value);return u.origin==="https://cdn.shopify.com"&&!u.username&&!u.password&&!u.hash&&/^\/s\/files\//.test(u.pathname)?u.href:null;}catch{return null;}
}
export function parseCandidateCommerceFrame(v:unknown):CandidateCommerceFrame {
 if(record(v)&&v.kind==="commerce-read"&&Object.keys(v).sort().join(",")==="bodyBase64,kind"&&typeof v.bodyBase64==="string"&&v.bodyBase64.length<=Math.ceil(CANDIDATE_COMMERCE_MAX_BODY/3)*4){
  const b=Buffer.from(v.bodyBase64,"base64");if(b.length&&b.length<=CANDIDATE_COMMERCE_MAX_BODY&&b.toString("base64")===v.bodyBase64)return {kind:v.kind,bodyBase64:v.bodyBase64};
 }
 if(record(v)&&v.kind==="commerce-image"&&Object.keys(v).sort().join(",")==="kind,url"){
  const url=candidateCommerceImageUrl(v.url);if(url)return {kind:v.kind,url};
 }
 throw Error("Candidate commerce frame denied.");
}
export function parseCandidateCommerceScope(v:unknown):CandidateCommerceScope|null {
 if(!record(v)||Object.keys(v).sort().join(",")!=="actorKey,projectId,snapshotSha256,sourceVersion,verificationId"||typeof v.actorKey!=="string"||!/^u:[a-f0-9]{64}$/.test(v.actorKey)||typeof v.projectId!=="string"||!/^[A-Za-z0-9_-]{4,128}$/.test(v.projectId)||typeof v.sourceVersion!=="number"||!Number.isSafeInteger(v.sourceVersion)||v.sourceVersion<0||typeof v.verificationId!=="string"||!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v.verificationId)||typeof v.snapshotSha256!=="string"||!/^[a-f0-9]{64}$/.test(v.snapshotSha256))return null;
 return {actorKey:v.actorKey,projectId:v.projectId,sourceVersion:v.sourceVersion,verificationId:v.verificationId,snapshotSha256:v.snapshotSha256};
}
export function parseCandidateCommerceReply(v:unknown,frame:CandidateCommerceFrame):CandidateCommerceReply {
 const max=frame.kind==="commerce-read"?CANDIDATE_COMMERCE_MAX_JSON:CANDIDATE_COMMERCE_MAX_IMAGE;
 if(!record(v)||Object.keys(v).sort().join(",")!=="bodyBase64,contentType,status"||v.status!==200||typeof v.contentType!=="string"||typeof v.bodyBase64!=="string"||v.bodyBase64.length>Math.ceil(max/3)*4)throw Error("Candidate commerce reply denied.");
 const bytes=Buffer.from(v.bodyBase64,"base64");if(!bytes.length||bytes.length>max||bytes.toString("base64")!==v.bodyBase64)throw Error("Candidate commerce reply denied.");
 if(frame.kind==="commerce-read"){
  if(v.contentType!=="application/json")throw Error("Candidate commerce reply denied.");
  const body:unknown=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes));if(!record(body)||Object.keys(body).sort().join(",")!=="ok,result"||body.ok!==true)throw Error("Candidate commerce reply denied.");
 }else if(!candidateCommerceImageMime(bytes,v.contentType))throw Error("Candidate commerce image denied.");
 return {status:200,contentType:v.contentType,bodyBase64:v.bodyBase64};
}
export function candidateCommerceImageMime(b:Uint8Array,mime:string):boolean {
 const x=Buffer.from(b);if(x.length<12)return false;
 if(mime==="image/jpeg")return x[0]===255&&x[1]===216&&x[2]===255;
 if(mime==="image/png")return x.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
 if(mime==="image/webp")return x.toString("ascii",0,4)==="RIFF"&&x.toString("ascii",8,12)==="WEBP";
 if(mime==="image/gif")return /^(GIF87a|GIF89a)$/.test(x.toString("ascii",0,6));
 if(mime==="image/avif")return x.toString("ascii",4,8)==="ftyp"&&/^(avif|avis)$/.test(x.toString("ascii",8,12));
 return false;
}
