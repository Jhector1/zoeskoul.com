import {describe,expect,it,vi} from "vitest";
import {withVerifiedAccountsIdentity,verifiedAccountsIdentity} from "./accountsVerifiedIdentity";
vi.mock("server-only",()=>({}));
const identity={id:"account-one",name:"A",email:"a@example.test",image:null,provider:"google" as const,authority:{epoch:"12345678-1234-4234-8234-123456789012",expiresAt:Date.now()+600000}};
describe("server-only verified Accounts exchange scope",()=>{
  it("does not expose identity without a verified scope",()=>expect(verifiedAccountsIdentity()).toBeNull());
  it("isolates concurrent exchange requests and clears identity when completed",async()=>{
    const second={...identity,id:"account-two"};
    const result=await Promise.all([withVerifiedAccountsIdentity(identity,async()=>{await Promise.resolve();return verifiedAccountsIdentity();}),withVerifiedAccountsIdentity(second,async()=>{await Promise.resolve();return verifiedAccountsIdentity();})]);
    expect(result).toEqual([identity,second]);expect(verifiedAccountsIdentity()).toBeNull();
  });
});
