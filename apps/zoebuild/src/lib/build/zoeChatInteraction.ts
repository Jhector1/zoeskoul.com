/** Presentation-only, versioned interaction envelope carried by the existing
 * durable chat text transport. No URLs, secrets, arbitrary HTML or action IDs.
 * All actual operations still require the existing authorized action route. */
export type ZoeChatInteraction = Readonly<{
  type:"connector"; projectId:string; connectorIds:readonly string[]; executionId:string|null;
}> | Readonly<{
  type:"clarification"; projectId:string; question:string; choices:readonly string[];
}>;
const PREFIX="[zoe-interaction-v1] ";
const projectIdValid=(v:unknown):v is string=>typeof v==="string"&&/^[A-Za-z0-9_-]{1,128}$/.test(v);
const textValid=(v:unknown,max:number):v is string=>typeof v==="string"&&v.trim()===v&&v.length>0&&v.length<=max&&!/[\x00-\x1f\x7f]/.test(v);
export function parseZoeClarificationChoices(value:unknown):readonly string[]|null {
  if(!Array.isArray(value)||value.length>4||value.some(v=>!textValid(v,160))||new Set(value).size!==value.length)return null;
  return Object.freeze([...value]);
}
export function readZoeChatInteraction(role:string,text:string,projectId:string):ZoeChatInteraction|null {
  if(role!=="assistant"||!projectIdValid(projectId)||!text.startsWith(PREFIX)||text.length>4096)return null;
  try {
    const v=JSON.parse(text.slice(PREFIX.length)) as Record<string,unknown>;
    if(!v||typeof v!=="object"||Array.isArray(v)||v.projectId!==projectId)return null;
    const keys=Object.keys(v).sort().join(",");
    if(v.type==="connector"&&keys==="connectorIds,executionId,projectId,type"&&(v.executionId===null||typeof v.executionId==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v.executionId))&&Array.isArray(v.connectorIds)&&v.connectorIds.length>0&&v.connectorIds.length<=8&&v.connectorIds.every(x=>typeof x==="string"&&/^[a-z][a-z0-9_-]{0,63}$/.test(x))&&new Set(v.connectorIds).size===v.connectorIds.length)
      return {type:"connector",projectId,connectorIds:[...v.connectorIds],executionId:v.executionId as string|null};
    if(v.type==="clarification"&&keys==="choices,projectId,question,type"&&textValid(v.question,2000)){
      const choices=parseZoeClarificationChoices(v.choices);if(choices&&choices.length>=2)return {type:"clarification",projectId,question:v.question,choices};
    }
  }catch{/* Render unknown text normally; never execute it. */}
  return null;
}
export function makeZoeChatInteraction(interaction:ZoeChatInteraction):string {
  const value=PREFIX+JSON.stringify(interaction);
  if(!readZoeChatInteraction("assistant",value,interaction.projectId))throw Error("Invalid conversation interaction.");
  return value;
}
