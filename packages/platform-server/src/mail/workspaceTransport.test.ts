import {describe,it,expect} from "vitest";
import {readMailChatProposal} from "./sdk";
import {workspaceReply} from "./workspaceTransport";
const fence=(v:unknown)=>"Review this:\n```json\n"+JSON.stringify(v)+"\n```";
describe("Mail chat and private response boundary",()=>{
 it("recognizes inert assistant proposals only",()=>{
  const proposal={action:"design.save",fields:{subject:"Welcome",source:"<mjml/>"}};
  expect(readMailChatProposal("assistant",fence(proposal))).toEqual(proposal);
  expect(readMailChatProposal("user",fence(proposal))).toBeNull();
  expect(readMailChatProposal("assistant",fence(proposal)+"\n"+fence(proposal))).toBeNull();
  expect(readMailChatProposal("assistant",fence({...proposal,projectId:"other"}))).toBeNull();
  expect(readMailChatProposal("assistant",fence({action:"send",fields:{}}))).toBeNull();
  expect(readMailChatProposal("assistant",fence({action:"profile",fields:{password:"never"}}))).toBeNull();
 });
 it("passes JSON without leaking upstream cookie or redirect headers",async()=>{
  const r=workspaceReply(Response.json({result:{ok:true}},{headers:{"Set-Cookie":"secret=1","Location":"https://other.invalid"}}));
  expect(await r.json()).toEqual({result:{ok:true}});expect(r.headers.has("set-cookie")).toBe(false);expect(r.headers.has("location")).toBe(false);
  expect(workspaceReply(new Response("redirect",{status:302,headers:{"content-type":"application/json"}})).status).toBe(503);
  expect(workspaceReply(new Response("<script/>",{headers:{"content-type":"text/html"}})).status).toBe(503);
 });
 it("passes only forced-download binary responses",async()=>{
  const body=new Uint8Array([1,2]);
  expect(workspaceReply(new Response(body,{headers:{"content-type":"application/octet-stream"}})).status).toBe(503);
  const r=workspaceReply(new Response(body,{headers:{"content-type":"application/octet-stream","content-disposition":'attachment; filename="mail.txt"'}}));
  expect(new Uint8Array(await r.arrayBuffer())).toEqual(body);expect(r.headers.get("content-security-policy")).toContain("sandbox");
 });
});
