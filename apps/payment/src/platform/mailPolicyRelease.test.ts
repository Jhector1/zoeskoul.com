import {expect,it} from "vitest";
import {readFileSync} from "node:fs";
import {reviewMailPolicyRelease} from "./mailPolicyRelease";
const raw=readFileSync(new URL("../../../../docs/zoemail/self-service-policy.json",import.meta.url));
const draft=()=>JSON.parse(raw.toString("utf8"));
const bytes=(v:unknown)=>Buffer.from(JSON.stringify(v));
it("reviews a complete six-tier ordinary-correspondence offer, bound to the approved bytes",()=>{
  const first=reviewMailPolicyRelease(raw);
  expect(first.configuration.rules.map(r=>r.plan)).toEqual(["builder.basic","builder.intermediate","builder.advanced","learning.monthly","learning.yearly","builder.free"]);
  expect(reviewMailPolicyRelease(raw,first.sha256)).toEqual(first);
  expect(()=>reviewMailPolicyRelease(Buffer.concat([raw,Buffer.from(" ")]),first.sha256)).toThrow();
});
it("refuses missing plans, changed precedence, unrestricted limits and delivery",()=>{
  const missing=draft();missing.rules.pop();expect(()=>reviewMailPolicyRelease(bytes(missing))).toThrow();
  const wrong=draft();[wrong.rules[0],wrong.rules[1]]=[wrong.rules[1],wrong.rules[0]];expect(()=>reviewMailPolicyRelease(bytes(wrong))).toThrow();
  for(const [k,v] of [["businessSends","101"],["providerConnections","0"],["attachmentBytes","25000000"],["marketingSends","1"],["transactionalSends","1"],["automations","1"]]){
    const invalid=draft();invalid.rules[0].limits[k]=v;expect(()=>reviewMailPolicyRelease(bytes(invalid))).toThrow();
  }
});
