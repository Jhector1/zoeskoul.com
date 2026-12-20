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
/** Shared fixed local document processor; no shell, credentials or temp files.
 * Text extraction and page rendering share the same concurrency and timeout. */
async function runProjectDocumentProcessor(bytes:Uint8Array,kind:string,arg:number,max:number,allowTruncatedOutput=false):Promise<{bytes:Buffer;cut:boolean}|null>{
 if(!bytes.length||bytes.length>PROJECT_DOCUMENT_INPUT_BUDGET||active>=2)return null;
 const production=process.env.NODE_ENV==="production";
 const script=production?"/app/apps/zoebuild/scripts/zoe-project-document-extract.py":[resolve(process.cwd(),"scripts/zoe-project-document-extract.py"),resolve(process.cwd(),"apps/zoebuild/scripts/zoe-project-document-extract.py")].find(existsSync);
 if(!script||!existsSync(script))return null;
 active++;
 try{
  return await new Promise<{bytes:Buffer;cut:boolean}|null>(done=>{
   const child=spawn(production?"/usr/bin/python3":"python3",["-I","-S",script,kind,String(arg)],{shell:false,stdio:["pipe","pipe","ignore"],cwd:"/",env:{NODE_ENV:"production",PATH:"/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin",LANG:"C.UTF-8",LC_ALL:"C.UTF-8",HOME:"/nonexistent"}});
   let size=0,failed=false,cut=false;const chunks:Buffer[]=[];
   const timer=setTimeout(()=>{failed=true;child.kill("SIGKILL");},10_000);
   child.on("error",()=>{failed=true;});
   child.stdin.on("error",()=>{});
   child.stdout.on("error",()=>{failed=true;child.kill("SIGKILL");});
   child.stdout.on("data",(chunk:Buffer)=>{
    if(failed||cut)return;
    const left=max-size;
    if(chunk.length>left){if(allowTruncatedOutput){chunks.push(chunk.subarray(0,left));size+=left;cut=true;}else failed=true;child.kill("SIGKILL");return;}
    chunks.push(chunk);size+=chunk.length;
   });
   child.once("close",code=>{clearTimeout(timer);done(!failed&&(code===0||cut)?{bytes:Buffer.concat(chunks,size),cut}:null);});
   child.stdin.end(bytes);
  });
 }catch{return null;}finally{active--;}
}

/** Render only inert PNG pixels from a bounded page, never inline PDF code.
 * The underlying subprocess is resource-limited, not a security sandbox. */
export async function renderProjectPdfPage(bytes:Uint8Array,page:number):Promise<Buffer|null>{
 if(!Number.isInteger(page)||page<1||page>40)return null;
 const output=await runProjectDocumentProcessor(bytes,"pdf-page",page,4*1024*1024);
 return output&&!output.cut&&output.bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))?output.bytes:null;
}

export async function extractProjectDocument(bytes:Uint8Array,mime:string,budget:number):Promise<DocumentResult>{
 if(!isExtractableProjectDocument(mime)||!Number.isSafeInteger(budget)||budget<1||budget>PROJECT_FILE_TEXT_BUDGET)return unavailable();
 const kind=documentTypes[mime];
 try{
  const output=await runProjectDocumentProcessor(bytes,kind,budget,kind==="pdf"?budget+4:budget*6+1024,kind==="pdf");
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
 }catch{return unavailable();}
}
