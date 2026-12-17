import "server-only";
import {spawn} from "node:child_process";
import {existsSync} from "node:fs";
import {resolve} from "node:path";
import {decodeProjectTextEvidence,PROJECT_FILE_TEXT_BUDGET} from "./projectFileTextEvidence";

const documentTypes:Readonly<Record<string,string>>=Object.freeze({
 "application/pdf":"pdf",
 "application/vnd.openxmlformats-officedocument.wordprocessingml.document":"docx",
 "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet":"xlsx",
 "application/vnd.openxmlformats-officedocument.presentationml.presentation":"pptx",
});
export function isExtractableProjectDocument(mime:string){return Object.hasOwn(documentTypes,mime);}
export const PROJECT_DOCUMENT_INPUT_BUDGET=20*1024*1024;
export const PROJECT_DOCUMENT_COUNT_BUDGET=4;
type DocumentResult=Readonly<{state:"text";text:string;truncated:boolean;consumed:number}|{state:"extraction-unavailable"|"no-text";consumed:number}>;
const unavailable=():DocumentResult=>({state:"extraction-unavailable",consumed:0});
let active=0;
/** Fixed local extractor; no shell, external URL, inherited credentials, or temp file.
 * Resource limits are not a security sandbox. All content remains untrusted. */
export async function extractProjectDocument(bytes:Uint8Array,mime:string,budget:number):Promise<DocumentResult>{
 if(!isExtractableProjectDocument(mime)||!bytes.length||bytes.length>PROJECT_DOCUMENT_INPUT_BUDGET||!Number.isSafeInteger(budget)||budget<1||budget>PROJECT_FILE_TEXT_BUDGET||active>=2)return unavailable();
 const kind=documentTypes[mime];
 const production=process.env.NODE_ENV==="production";
 const script=production?"/app/apps/zoebuild/scripts/zoe-project-document-extract.py":[resolve(process.cwd(),"scripts/zoe-project-document-extract.py"),resolve(process.cwd(),"apps/zoebuild/scripts/zoe-project-document-extract.py")].find(existsSync);
 if(!script||!existsSync(script))return unavailable();
 active++;
 try{
  const output=await new Promise<{bytes:Buffer;cut:boolean}|null>(done=>{
   const child=spawn(production?"/usr/bin/python3":"python3",["-I","-S",script,kind,String(budget)],{shell:false,stdio:["pipe","pipe","ignore"],cwd:"/",env:{NODE_ENV:"production",PATH:"/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin",LANG:"C.UTF-8",LC_ALL:"C.UTF-8",HOME:"/nonexistent"}});
   const max=kind==="pdf"?budget+4:budget*6+1024;
   let size=0,failed=false,cut=false;const chunks:Buffer[]=[];
   const timer=setTimeout(()=>{failed=true;child.kill("SIGKILL");},10_000);
   child.on("error",()=>{failed=true;});
   child.stdin.on("error",()=>{});
   child.stdout.on("error",()=>{failed=true;child.kill("SIGKILL");});
   child.stdout.on("data",(chunk:Buffer)=>{
    if(failed||cut)return;
    const left=max-size;
    if(chunk.length>left){if(kind==="pdf"){chunks.push(chunk.subarray(0,left));size+=left;cut=true;}else failed=true;child.kill("SIGKILL");return;}
    chunks.push(chunk);size+=chunk.length;
   });
   child.once("close",code=>{clearTimeout(timer);done(!failed&&(code===0||cut)?{bytes:Buffer.concat(chunks,size),cut}:null);});
   child.stdin.end(bytes);
  });
  if(!output)return unavailable();
  if(kind==="pdf"){
   const decoded=decodeProjectTextEvidence(output.bytes,budget);
   if(decoded.state!=="text")return unavailable();
   if(!decoded.text.trim())return {state:"no-text",consumed:0};
   // The first 40 pages only; never imply a complete document or OCR.
   return {...decoded,text:decoded.text.trim(),truncated:true};
  }
  let parsed:unknown;try{parsed=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(output.bytes));}catch{return unavailable();}
  if(!parsed||typeof parsed!=="object"||Array.isArray(parsed)||Object.keys(parsed).length!==2)return unavailable();
  const {text,truncated}=parsed as {text?:unknown;truncated?:unknown};
  if(typeof text!=="string"||typeof truncated!=="boolean"||text.includes("\0"))return unavailable();
  const consumed=new TextEncoder().encode(text).length;if(consumed>budget)return unavailable();
  if(!text.trim())return {state:"no-text",consumed:0};
  return {state:"text",text,truncated,consumed};
 }catch{return unavailable();}finally{active--;}
}
