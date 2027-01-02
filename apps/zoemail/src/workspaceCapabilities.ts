import type {Context} from "@zoeskoul/platform-server/mail/policy";
import {mailActionEnabled} from "./runtimePolicy";

// UI discovery only: every actual command still checks the action gate and
// its authoritative business/project permissions on the server.
export function workspaceCapabilities(ctx:Context,env:Readonly<Record<string,string|undefined>>=process.env){
  const has=(permission:string)=>ctx.rights.some(([kind,id,p])=>kind==="workspace" && id===ctx.businessId && p===permission);
  const allowed=(action:string,...permissions:string[])=>mailActionEnabled(action,env) && permissions.every(has);
  const dispatchBudget=(ctx.limits.marketingSends??0n)>0n && (ctx.limits.campaignConcurrency??0n)>0n;
  return {
    send:mailActionEnabled("send",env) && (ctx.limits.businessSends??0n)>0n,
    connectionAllowance:(ctx.limits.providerConnections??0n)>0n,
    connect:allowed("connect","mail.connect") && (ctx.limits.providerConnections??0n)>0n,
    studio:allowed("design.preview","mail.studio"),
    ai:allowed("design.ai","mail.studio"),
    publication:allowed("design.publishImage","mail.studio"),
    testSend:allowed("design.test","mail.studio"),
    campaigns:allowed("campaign.list","mail.marketing"),
    campaignDraft:allowed("campaign.create","mail.marketing","mail.studio","mail.contacts") && dispatchBudget,
    automation:dispatchBudget && (ctx.limits.automations??0n)>0n && allowed("automation.schedule","mail.marketing","mail.studio","mail.contacts","mail.approve"),
    campaignDispatch:dispatchBudget && allowed("campaign.schedule","mail.marketing","mail.studio","mail.contacts","mail.approve"),
    subscribers:allowed("subscribers.list","mail.marketing","mail.contacts"),
    forms:allowed("form.list","mail.forms"),
    domains:allowed("sender.list","mail.domain"),
    administration:allowed("administration","mail.contacts"),
  };
}
