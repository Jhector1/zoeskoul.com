/** Repair only the recognizable legacy citation envelope for display. No
 * persisted answer or citation destination is changed. Never decode escaped
 * brackets, HTML, math commands or arbitrary links. */
export function restoreSearchEmphasis(text:string):string{
 // Avoid interpreting intentionally literal examples or fenced code.
 if(text.includes("`")||text.includes("~~~"))return text;
 return text.replace(/\\\*\\\*([^*\\\n]{1,500})\\\*\\\*/g,"**$1**");
}

export function presentZoeSearchMarkdown(message:string):string{
 const suffix=message.lastIndexOf("\n\n**Sources**\n");
 if(suffix<0)return message;
 const body=message.slice(0,suffix),list=message.slice(suffix+"\n\n**Sources**\n".length);
 if(!/\\\*\\\*/.test(body)&&!/\(\\\[[^\n]+?\\\]\(\s*\)\)/.test(body))return message;
 const sources=new Map<string,string>();
 const lines=list.trimEnd().split("\n");
 if(lines.length>60)return message;
 for(const line of lines){
  const match=line.match(/^(\d+)\. \[([^\n]+)\]\(<(https?:\/\/[^<>\s]+)>\)$/);
  if(!match||Number(match[1])!==sources.size+1)return message;
  try{
   const url=new URL(match[3]);
   if(url.username||url.password||url.port||!url.hostname.includes("."))return message;
  }catch{return message;}
  sources.set(match[1],match[3]);
 }
 // Require an existing exact inline citation from the same source list.
 if(![...sources].some(([n,url])=>body.includes("["+n+"](<"+url+">)")))return message;
 // Never transform code examples, including the escaped backtick legacy form.
 if(body.includes("`")||body.includes("~~~"))return message;
 const cleaned=restoreSearchEmphasis(body).replace(/\(\\\[([a-z0-9.-]+)\\\]\(\s*\)\)\s*(\[(\d+)\]\(<(https?:\/\/[^<>\s]+)>\))/gi,
   (original,domain:string,citation:string,n:string,url:string)=>{
     if(sources.get(n)!==url)return original;
     try{return new URL(url).hostname.toLowerCase()===domain.toLowerCase()?citation:original;}catch{return original;}
   });
 // Source titles may have PDF layout whitespace; normalize titles only.
 const cleanList=lines.map(line=>line.replace(/^(\d+\. \[)([^\n]+)(\]\(<https?:\/\/[^<>\s]+>\))$/,(_all,prefix:string,title:string,tail:string)=>prefix+title.replace(/\s+/gu," ")+tail)).join("\n");
 return cleaned+"\n\n**Sources**\n"+cleanList;
}
