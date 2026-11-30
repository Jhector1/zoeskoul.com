import {describe, expect, it} from "vitest";
import {ordinaryTanstackRestoreAvailable as eligible} from "./savedRevisionRestorePolicy";

const settings={zoeBuild:{stackId:"tanstack-start-v1",templateId:"tanstack-start-v1"},dependency:"original"};
const meta={stackId:"tanstack-start-v1",templateId:"tanstack-start-v1"};
const head: {currentVersion:number;visibility:string;shareToken:string|null;settings:unknown;meta:unknown}={currentVersion:42,visibility:"private",shareToken:null,settings,meta};
const target={version:41,settings:structuredClone(settings),meta};
const input={stackId:"tanstack-start-v1",head,headRevisionMeta:meta,target,manifestVersions:new Set<number>()};

describe("ordinary TanStack history eligibility",()=>{
  it("accepts exact same-stack private snapshots and a head-only history selection",()=>{
    expect(eligible(input)).toBe(true);
    expect(eligible({...input,head:{...head,currentVersion:43},headRevisionMeta:undefined})).toBe(true);
  });
  it("rejects either managed marker even when its value is null and either manifest regardless of rollout",()=>{
    expect(eligible({...input,headRevisionMeta:{...meta,managedBinaryRevisionDigest:null}})).toBe(false);
    expect(eligible({...input,head:{...head,meta:{...meta,managedBinaryRevisionDigest:"digest"}}})).toBe(false);
    expect(eligible({...input,target:{...target,meta:{...meta,managedBinaryRevisionDigest:null}}})).toBe(false);
    for(const version of [41,42]) expect(eligible({...input,manifestVersions:new Set([version])})).toBe(false);
  });
  it("rejects changed settings, incompatible metadata and ambiguous stack provenance",()=>{
    expect(eligible({...input,target:{...target,settings:{...settings,dependency:"different"}}})).toBe(false);
    expect(eligible({...input,target:{...target,meta:{stackId:"react-vite-v1"}}})).toBe(false);
    expect(eligible({...input,target:{...target,meta:{templateId:"react-vite-v1"}}})).toBe(false);
    expect(eligible({...input,head:{...head,settings:{} ,meta:{}},target:{...target,settings:{},meta:{}}})).toBe(false);
    expect(eligible({...input,head:{...head,settings:null},target:{...target,settings:null}})).toBe(false);
  });
  it("rejects shared, public, wrong-stack, same, future or invalid targets",()=>{
    expect(eligible({...input,head:{...head,shareToken:"share"}})).toBe(false);
    expect(eligible({...input,head:{...head,visibility:"public"}})).toBe(false);
    expect(eligible({...input,stackId:"react-vite-v1"})).toBe(false);
    for(const version of [0,42,43,1.5]) expect(eligible({...input,target:{...target,version}})).toBe(false);
  });
});
