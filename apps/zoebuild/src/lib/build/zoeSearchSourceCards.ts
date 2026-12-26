/** A presentation of the existing numbered search envelope, not a new
 * Markdown parser. Unknown or incomplete envelopes stay ordinary Markdown. */
export const ZOE_SOURCE_THUMBNAIL_LIMIT = 8;
export type ZoeSearchSourceCard = Readonly<{number:number;title:string;url:string;hostname:string}>;
const entities:Record<string,string>={"&amp;":"&","&lt;":"<","&gt;":">","&#91;":"[","&#93;":"]","&#58;":":","&#64;":"@","&#92;":"\\","&#36;":"$"};
export function readZoeSearchSourceCards(message:string):{body:string;sources:ZoeSearchSourceCard[]}|null {
 const delimiter="\n\n**Sources**\n",offset=message.lastIndexOf(delimiter);
 if(offset<0)return null;
 const body=message.slice(0,offset),lines=message.slice(offset+delimiter.length).trimEnd().split("\n");
 if(lines.length>60||!body.trim())return null;
 const sources:ZoeSearchSourceCard[]=[],seen=new Set<string>();
 for(const line of lines){
  const match=/^(\d+)\. \[([^\n]+)\]\(<(https?:\/\/[^<>\s]+)>\)$/.exec(line);
  if(!match||Number(match[1])!==sources.length+1||match[3].length>2048||seen.has(match[3]))return null;
  try{
   const url=new URL(match[3]);
   if(!["http:","https:"].includes(url.protocol)||url.username||url.password||url.port||!url.hostname.includes(".")||/[\x00-\x20<>]/.test(match[3]))return null;
   const title=match[2].replace(/\\([`*_!~|])/g,"$1").replace(/&(?:amp|lt|gt|#91|#93|#58|#64|#92|#36);/g,m=>entities[m]).trim().slice(0,180);
   sources.push({number:Number(match[1]),title:title||url.hostname,url:match[3],hostname:url.hostname});seen.add(match[3]);
  }catch{return null;}
 }
 if(!sources.some(s=>body.includes(`[${s.number}](<${s.url}>)`)))return null;
 return {body,sources};
}
