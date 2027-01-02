import {hostname} from "./network";
type Profile={imap:string;smtp:string;port:number};
type Connection=Profile & {provider:string;email:string;tenantId:string};
export const oauthHosts={
  google:{imap:"imap.gmail.com",smtp:"smtp.gmail.com",port:465},
  microsoft:{imap:"outlook.office365.com",smtp:"smtp.office365.com",port:587}
};
export type OAuthProvider=keyof typeof oauthHosts;
export function oauthProvider(value:unknown):value is OAuthProvider{return value==="google"||value==="microsoft";}
export function selfService(env=process.env){
  return env.ZOEMAIL_SELF_SERVICE==="1" && env.ZOEMAIL_DIRECTORY_PEER==="1" && !env.ZOEMAIL_APPROVED_ACCOUNTS;
}
const match=(a:Profile,b:Profile)=>a.imap===b.imap && a.smtp===b.smtp && a.port===b.port;
export function reviewedProvider(box:Connection,env=process.env){
  if(!selfService(env) || env.ZOEMAIL_BUSINESS!==box.tenantId)return false;
  if(oauthProvider(box.provider))return match(box,oauthHosts[box.provider]);
  if(!["network-solutions","generic"].includes(box.provider) ||
     /@(gmail\.com|googlemail\.com|hotmail\.com|outlook\.com|live\.com)$/i.test(box.email) ||
     [box.imap,box.smtp].some(host=>/(^|\.)(gmail|googlemail|google|outlook|office365|live|hotmail)\.com$/i.test(host)))return false;
  // Only exact, centrally reviewed pairs. Never construct a host from a customer's domain.
  const profiles=JSON.parse(env.ZOEMAIL_PROVIDER_CATALOG??"[]");
  return Array.isArray(profiles) && profiles.length<=128 && profiles.some(p=>p && p.provider===box.provider &&
    (p.port===465||p.port===587) && match(box,{imap:hostname(p.imap),smtp:hostname(p.smtp),port:p.port}));
}
