import type {Box, Letter} from "./types";

export function replyRecipients(message:Letter, boxes:Box[], all:boolean){
  const own=new Set(boxes.map(b=>b.email.toLowerCase()));
  const addresses=(value:string)=>value.split(",").map(s=>s.trim()).filter(s=>s&&!own.has(s.toLowerCase()));
  return [...new Set([...addresses(message.replyTo||message.sender),...(all?addresses(message.recipients):[])])].join(", ");
}
