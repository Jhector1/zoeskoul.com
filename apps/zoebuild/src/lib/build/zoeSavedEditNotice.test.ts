import {describe,it,expect} from "vitest";
import {zoeSavedEditNoticeKey,type ZoeAppliedRevision} from "./zoeRevisionRecovery";
const receipt:ZoeAppliedRevision={projectId:"project-a",sourceVersion:5,activeSavedVersion:4,previousSavedVersion:3,editedPaths:["src/index.tsx"]};
describe("saved edit notice identity",()=>{
 it("uses the exact durable revision identity rather than object identity or text",()=>{
  const key=zoeSavedEditNoticeKey(receipt,"project-a",5,4);
  expect(key).toBe(JSON.stringify(["project-a",5,4,3]));
  expect(zoeSavedEditNoticeKey({...receipt,editedPaths:[...receipt.editedPaths]},"project-a",5,4)).toBe(key);
 });
 it("does not offer a success notice for stale, absent or foreign receipts",()=>{
  for(const args of [[receipt,"project-b",5,4],[receipt,"project-a",6,4],[receipt,"project-a",5,5],[null,"project-a",5,4],[{...receipt,previousSavedVersion:4},"project-a",5,4]] as const){
   expect(zoeSavedEditNoticeKey(args[0],args[1],args[2],args[3])).toBeNull();
  }
 });
 it("a new saved edit gets a fresh dismissal identity",()=>{
  const key=zoeSavedEditNoticeKey(receipt,"project-a",5,4);
  expect(zoeSavedEditNoticeKey({...receipt,sourceVersion:6,activeSavedVersion:5,previousSavedVersion:4},"project-a",6,5)).not.toBe(key);
 });
});
