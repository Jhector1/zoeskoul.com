import {BOUNDED_ORIGINAL_BYTES} from "@/lib/build/originalMultipartPolicy";

export const ZOE_LONG_PASTE_CHARS = 4_000;
export const ZOE_PASTED_TEXT_INSTRUCTION = "Read the attached pasted text as my message. If it contains a request, respond to it; if it is only evidence or a log, explain the relevant findings.";

/** Never truncate or consume a clipboard item that cannot be attached. */
export function prepareZoePastedText(text:string, availableSlots:number, now=new Date()) {
  if(text.length<=ZOE_LONG_PASTE_CHARS)return {kind:"inline"} as const;
  if(availableSlots<1)return {kind:"blocked",message:"Remove an attachment before pasting this long text. Your clipboard is unchanged."} as const;
  if(text.length>BOUNDED_ORIGINAL_BYTES||text.includes("\0")||/[\uD800-\uDFFF]/u.test(text))return {kind:"blocked",message:"This pasted text cannot be attached as a private text file. Your clipboard is unchanged."} as const;
  const stamp=now.toISOString().replace(/[:.]/g,"-");
  const file=new File([text],`Pasted text ${stamp}.txt`,{type:"text/plain"});
  if(file.size>BOUNDED_ORIGINAL_BYTES)return {kind:"blocked",message:"Pasted text exceeds the 64 MiB attachment limit. Your clipboard is unchanged."} as const;
  return {kind:"attachment",file} as const;
}
