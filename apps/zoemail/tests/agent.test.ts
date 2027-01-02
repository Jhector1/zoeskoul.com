import {expect,it} from "vitest";
import {reviewProposal,readMailChatProposal} from "@zoeskoul/platform-server/mail/sdk";
import {replyRecipients} from "../../../packages/zoemail-ui/src/replyRecipients";
import {workspaceCapabilities} from "../src/workspaceCapabilities";
import type {Context} from "@zoeskoul/platform-server/mail/policy";
import type {Letter, Box} from "../../../packages/zoemail-ui/src/types";

const campaignId="a".repeat(36);
it("keeps AI tools data-only until the authorized Mail actor selects scope",()=>{
  for(const [action,fields] of Object.entries({
    "mailbox.search":{q:"order"},"mailbox.draft":{body:"draft"},"mailbox.reply":{body:"thanks"},
    "mailbox.send":{body:"hello",subject:"status",to:"test@example.org"},
    "automation.schedule":{campaignId},"campaign.create":{budget:1}
  })){
    const text="\u0060\u0060\u0060json\n"+JSON.stringify({action,fields})+"\n\u0060\u0060\u0060";
    expect(readMailChatProposal("assistant",text)).toEqual({action,fields});
    expect(readMailChatProposal("user",text)).toBeNull();
    for(const key of ["approval","confirm","requestId","boxId","tenantId","projectId","identity","stamp","replyId","bcc"])
      expect(()=>reviewProposal(action,{...fields,[key]:"bad"})).toThrow();
  }
  expect(()=>reviewProposal("mailbox.reply",{body:"x",to:"other@example.org"})).toThrow();
  expect(()=>reviewProposal("mailbox.send",{body:"x",to:"one\nBcc: two"})).toThrow();
  expect(()=>reviewProposal("mailbox.search",{q:" "})).toThrow();
  expect(()=>reviewProposal("send",{body:"x"})).toThrow();
});
it("derives the reply from the reviewed message and excludes the current mailbox",()=>{
  const message={replyTo:"sender@example.org",sender:"other@example.org",recipients:"Me@example.org, b@example.org"} as Letter;
  const boxes=[{email:"me@example.org"}] as Box[];
  expect(replyRecipients(message,boxes,false)).toBe("sender@example.org");
  expect(replyRecipients(message,boxes,true)).toBe("sender@example.org, b@example.org");
});
it("requires dispatch permission and an explicit automation grant",()=>{
  const ctx:Context={userId:"a",businessId:"a",rights:[],limits:{marketingSends:1n,campaignConcurrency:1n,automations:1n}};
  const enabled=()=>workspaceCapabilities(ctx,{NODE_ENV:"test",ZOEMAIL_LOCAL:"1"}).automation;
  expect(enabled()).toBe(false);
  ctx.rights=["mail.marketing","mail.approve","mail.contacts","mail.studio"].map(p=>["workspace","a",p]);
  expect(enabled()).toBe(true);
  ctx.limits={...ctx.limits,automations:0n};
  expect(enabled()).toBe(false);
});
