import {describe,expect,it} from "vitest";
import {publicationAttemptMessage} from "./publicationCommandState";
const base={pending:false,supersessionAvailable:false,hasActive:false};
describe("publication attempt presentation",()=>{
 it("separates failure from the last committed release",()=>{
  expect(publicationAttemptMessage({...base,status:"failed",hasActive:true})).toBe("The latest publication was not confirmed. A committed release remains recorded.");
  expect(publicationAttemptMessage({...base,status:"failed"})).not.toContain("remains recorded");
 });
 it("does not invite retry when an operation is pending",()=>{
  expect(publicationAttemptMessage({...base,status:"failed",pending:true})).toContain("needs recovery");
  expect(publicationAttemptMessage({...base,status:"failed",pending:true,supersessionAvailable:true})).toContain("newer saved revision");
 });
 it("never equates a committed deployment with verified HTTPS",()=>{
  expect(publicationAttemptMessage({...base,status:"succeeded",hasActive:true})).toMatch(/verify public access/i);
  expect(publicationAttemptMessage({...base,status:undefined,hasActive:true})).toBeNull();
 });
 it("keeps running and canceled outcomes distinct",()=>{
  expect(publicationAttemptMessage({...base,status:"running",pending:true})).toBe("Publication in progress.");
  expect(publicationAttemptMessage({...base,status:"queued"})).toBe("Publication in progress.");
  expect(publicationAttemptMessage({...base,status:"canceled"})).toBe("Publication canceled.");
 });
});
