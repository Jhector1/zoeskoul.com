import {createHash} from "node:crypto";
import {parseMailPolicy} from "./mailResources";

// Initial self-service offer: one shared policy, no customer-specific override.
// These ceilings are the reviewed pilot limits, not an active commercial offer.
const ordered = ["builder.basic","builder.intermediate","builder.advanced","learning.monthly","learning.yearly","builder.free"];
const ordinary = {contacts:500,mailboxes:1,syncMessages:50,historyMessages:500,attachmentBytes:3000000,
  storageBytes:1000000000,businessSends:100,providerConnections:1} as const;
const closed = ["subscribers","audiences","transactionalSends","marketingSends","campaignConcurrency","automations"] as const;
function requireReview(ok:unknown):asserts ok {if(!ok)throw Error("MAIL_SELF_SERVICE_REVIEW_REFUSED");}
export function reviewMailPolicyRelease(raw:Buffer,expectedSha?:string){
  requireReview(raw.length>0 && raw.length<=65536);
  const sha256=createHash("sha256").update(raw).digest("hex");
  requireReview(expectedSha===undefined || (/^[a-f0-9]{64}$/.test(expectedSha) && sha256===expectedSha));
  const configuration=parseMailPolicy(JSON.parse(raw.toString("utf8")));
  requireReview(configuration.rules.length===ordered.length && configuration.rules.every((r,i)=>r.plan===ordered[i]));
  for(const rule of configuration.rules){
    for(const k of Object.keys(ordinary) as (keyof typeof ordinary)[]){
      const n=BigInt(rule.limits[k]);
      requireReview(n>0n && n<=BigInt(ordinary[k]));
    }
    for(const k of closed)requireReview(rule.limits[k]==="0");
  }
  return {sha256,configuration};
}
