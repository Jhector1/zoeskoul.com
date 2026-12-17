import {escapeProjectFileLabel} from "./projectFileOrganizationContract";
export type ProjectFileReadEvidence=Readonly<{name:string;mimeType:string;byteLength:number;state:"retained-only"|"not-requested"|"text"|"invalid-text"|"budget-exhausted"|"extraction-unavailable"|"no-text";extraction?:"document";text?:string;truncated?:boolean}>;
/** Bounded read-only text evidence. Content is untrusted data, never a tool command. */
export const PROJECT_FILE_TEXT_BUDGET=48*1024;
const textMimes=new Set(["text/plain","text/markdown","text/csv","application/json"]);
export function isReadableProjectText(mime:string){return textMimes.has(mime);}
export function decodeProjectTextEvidence(bytes:Uint8Array,budget:number,originalByteLength=bytes.byteLength){
 if(!Number.isSafeInteger(budget)||budget<0||budget>PROJECT_FILE_TEXT_BUDGET||!Number.isSafeInteger(originalByteLength)||originalByteLength<bytes.byteLength||bytes.byteLength<Math.min(originalByteLength,budget))throw Error("PROJECT_FILE_TEXT_BUDGET_INVALID");
 const size=Math.min(bytes.byteLength,budget),truncated=size<originalByteLength;
 try{
  // stream mode avoids treating a split final UTF-8 code point as corruption.
  const text=new TextDecoder("utf-8",{fatal:true}).decode(bytes.subarray(0,size),{stream:truncated});
  if(text.includes("\0"))return {state:"invalid-text" as const,consumed:size};
  return {state:"text" as const,text,truncated,consumed:size};
 }catch{return {state:"invalid-text" as const,consumed:size};}
}

export function formatProjectFileReadStatus(files:readonly ProjectFileReadEvidence[]){
 const status=(file:ProjectFileReadEvidence)=>file.state==="text"?(file.extraction==="document"?(file.truncated?"Selected document text extracted (partial; no OCR, layout or calculated formulas)":"Document text extracted (no OCR, layout or calculated formulas)"):(file.truncated?"Text read partially (current analysis size limit)":"Text read")):file.state==="retained-only"?"Retained privately; this format is not extracted yet":file.state==="not-requested"?"Retained privately; contents not requested":file.state==="invalid-text"?"Retained privately; not valid UTF-8 text":file.state==="no-text"?"Retained privately; no extractable text found in the inspected content (OCR is not enabled)":file.state==="extraction-unavailable"?"Retained privately; document extraction could not be completed": "Retained privately; current analysis size limit reached";
 return ["Project attachment status:","",...files.map(file=>`- ${escapeProjectFileLabel(file.name)} — ${status(file)} (${file.byteLength.toLocaleString("en-US")} bytes).`),"","No application source or stored files were changed."].join("\n");
}
