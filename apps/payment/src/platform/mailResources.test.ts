import {expect,it} from "vitest";
import {resourcesV1} from "@zoeskoul/platform-server/mail/resources";
import {parseMailPolicy} from "./mailResources";
const limits=Object.fromEntries(Object.keys(resourcesV1).map(k=>[k,"1"]));
const rule={plan:"builder.free",limits};
it("requires a bounded, complete, ordered allocation without implicit grants",()=>{
  const parse=(...rules:unknown[])=>parseMailPolicy({schemaVersion:1,rules});
  expect(parse().rules).toEqual([]);
  expect(parse(rule).rules).toEqual([rule]);
  for(const patch of [{mailboxes:"0"},{storageBytes:"0"},{unknown:"1"},{contacts:1},{contacts:"-1"},{contacts:"9007199254740992"},{contacts:"unlimited"}])
    expect(()=>parse({...rule,limits:{...limits,...patch}})).toThrow();
  expect(()=>parse({...rule,limits:{mailboxes:"1"}})).toThrow();
  expect(()=>parse({...rule,plan:"all"})).toThrow();
  expect(()=>parse(rule,rule)).toThrow();
  expect(()=>parse(rule,{...rule,plan:"builder.basic"})).toThrow();
});
