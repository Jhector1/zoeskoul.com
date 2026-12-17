import {describe,expect,it} from "vitest";
import {signDevelopmentMigrationTicket,readDevelopmentMigrationTicket,developmentMigrationAuthorityKey,type DevelopmentMigrationTicket} from "./standaloneDevelopmentMigrationTicket";
const key="a".repeat(64),now=1234567890000;
const ticket:DevelopmentMigrationTicket={ownerId:"owner-1",projectId:"project-1",sourceVersion:2,attemptId:"12345678-1234-4234-8234-123456789abc",snapshotSha256:"b".repeat(64),resourceId:"resource-1",allocationId:"c".repeat(32),baseline:[],history:[{name:"init",checksum:"d".repeat(64)}],actorKey:"u:"+"e".repeat(64),executionId:"12345678-1234-4234-8234-123456789abd",operationId:"zb:edit:project-1:12345678-1234-4234-8234-123456789abe",checkpointSha256:"f".repeat(64),bindingFingerprint:"1".repeat(64),expiresAtMs:now+60000};
describe("Development migration private ticket",()=>{
 it("binds canonical exact fields and rejects altered bytes, key or expiry",()=>{
  const token=signDevelopmentMigrationTicket(ticket,key,now);expect(readDevelopmentMigrationTicket(token,key,now)).toEqual(ticket);
  expect(readDevelopmentMigrationTicket(token,"b".repeat(64),now)).toBeNull();
  expect(readDevelopmentMigrationTicket(token.slice(0,-1)+(token.endsWith("0")?"1":"0"),key,now)).toBeNull();
  expect(readDevelopmentMigrationTicket(token,key,ticket.expiresAtMs)).toBeNull();
  expect(readDevelopmentMigrationTicket(token+".extra",key,now)).toBeNull();
 });
 it("rejects mismatched baseline, bad operation identity, extra fields and excessive lease",()=>{
  for(const changed of [{baseline:[{name:"wrong",checksum:"d".repeat(64)}]},{operationId:ticket.operationId.replace("project-1","project-2")},{expiresAtMs:now+900001},{history:[]},{unexpected:"field"}])expect(()=>signDevelopmentMigrationTicket({...ticket,...changed},key,now)).toThrow();
 });
 it("signs exact existing history and rejects rewritten baseline",()=>{
  const append={...ticket,baseline:ticket.history,history:[...ticket.history,{name:"next",checksum:"a".repeat(64)}]};
  expect(readDevelopmentMigrationTicket(signDevelopmentMigrationTicket(append,key,now),key,now)).toEqual(append);
  expect(readDevelopmentMigrationTicket(signDevelopmentMigrationTicket({...append,history:ticket.history},key,now),key,now)?.baseline).toEqual(ticket.history);
  expect(()=>signDevelopmentMigrationTicket({...append,baseline:[{name:"init",checksum:"0".repeat(64)}]},key,now)).toThrow();
 });
 it("requires distinct server-only signing authority",()=>{expect(developmentMigrationAuthorityKey({})).toBeNull();expect(developmentMigrationAuthorityKey({ZOEBUILD_APP_DB_DEVELOPMENT_MIGRATION_KEY:key,ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET:key})).toBeNull();expect(developmentMigrationAuthorityKey({ZOEBUILD_APP_DB_DEVELOPMENT_MIGRATION_KEY:key,ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET:"s".repeat(40)})).toBe(key);});
});
