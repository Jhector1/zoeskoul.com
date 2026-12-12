import {describe,it,expect} from "vitest";
import {readZoeComposerImageAttachments,retainZoeComposerImages} from "./zoeComposerImageAttachments";
import {chatDraftForTurn} from "./zoeChatMessageActions";
import {privateMediaPath} from "../../components/builder/projectMediaClient";

const projectId="project-123";
const ids=Array.from({length:9},(_,i)=>`asset_${i.toString(16).padStart(32,"0")}`);
const prefix="\n\nAttached project images (owner-verified asset references; use the existing media catalog): ";
const suffix=". The text model has metadata, not image pixels. Do not invent visual observations.";
const empty="I attached images. Use them for the immediately preceding request if that instruction is clear; otherwise ask what I would like to do with them. Do not edit without an instruction.";
const saved=(text:string,assets:readonly string[])=>`${text||empty}${prefix}${assets.join(", ")}${suffix}`;
const read=(text:string)=>readZoeComposerImageAttachments("user",text);

describe("retained uploaded image presentation",()=>{
  it("keeps ordinary messages unchanged",()=>expect(read("Hello")).toBeNull());
  it("separates one attachment from clean user text",()=>expect(read(saved("Use this image",ids.slice(0,1)))).toEqual({text:"Use this image",assetIds:ids.slice(0,1)}));
  it("restores multiple image identities in order",()=>expect(read(saved("Use these",ids.slice(0,8)))).toEqual({text:"Use these",assetIds:ids.slice(0,8)}));
  it("does not fabricate a user prompt for attachment-only turns",()=>expect(read(saved("",ids.slice(0,2)))).toEqual({text:"",assetIds:ids.slice(0,2)}));
  it("does not interpret assistant text as an uploaded attachment",()=>expect(readZoeComposerImageAttachments("assistant",saved("Use this",ids.slice(0,1)))).toBeNull());
  it("rejects incomplete, duplicate, over-limit and invalid receipts",()=>{
    for(const text of [saved("Use",ids).slice(0,-1),saved("Use",ids),saved("Use",[ids[0]!,ids[0]!]),saved("Use",["../../other"]),saved("Use",[])])expect(read(text)).toBeNull();
  });
  it("reuses only visible text as an editable draft and asks for reattachment",()=>{
    expect(chatDraftForTurn([{role:"user",text:saved("Use this",ids.slice(0,1)),clientTurnId:"123e4567-e89b-42d3-a456-426614174000"}],0)).toEqual({text:"Use this",reattachMedia:true});
    expect(chatDraftForTurn([{role:"user",text:saved("",ids.slice(0,1)),clientTurnId:"123e4567-e89b-42d3-a456-426614174000"}],0)).toBeNull();
  });
  it("preserves the exact current durable submission text",async()=>{
    const file=new File([new Uint8Array([1,2,3])],"reference.png",{type:"image/png"});
    const id=ids[0]!;
    const transport:typeof fetch=async()=>Response.json({ok:true,asset:{id,kind:"image",origin:"uploaded",mimeType:file.type,width:1,height:1,byteLength:file.size,altText:null,previewPath:privateMediaPath(projectId,id)}});
    const result=await retainZoeComposerImages({projectId,prompt:"Use this",files:[file],signal:new AbortController().signal},transport);
    expect(result).toBe(saved("Use this",[id]));
    expect(read(result)).toEqual({text:"Use this",assetIds:[id]});
  });
});
