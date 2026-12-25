import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
import {ZOEBUILD_TIMING as timing} from "@zoeskoul/build-executor-contracts";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {createDurablePreviewGrant,digestDurablePreviewGrant,lookupDurablePreviewGrant,
  checkDurablePreviewGrant,renewDurablePreviewGrant,touchDurablePreviewGrant,revokeDurablePreviewGrants,
  DURABLE_PREVIEW_GRANT_IDLE_MS,DURABLE_PREVIEW_GRANT_ABSOLUTE_MS} from "./reactPreviewDevelopmentDurableGrant";
vi.mock("server-only",()=>({}));
vi.mock("@zoeskoul/platform-server/prisma",()=>({prisma:{$executeRaw:vi.fn(),$queryRaw:vi.fn()}}));
const identity={userId:"owner_1",buildProjectId:"project_1",
  previewId:"preview_11111111-1111-4111-8111-111111111111",sourceVersion:7};
const row={id:"f".repeat(64),userId:identity.userId,buildProjectId:identity.buildProjectId,
 previewId:identity.previewId,sourceVersionFloor:7,revokedAt:null,expiresAt:new Date(Date.now()+60_000),
 absoluteExpiresAt:new Date(Date.now()+1_000_000)};
beforeEach(()=>{vi.resetAllMocks();vi.mocked(prisma.$executeRaw).mockResolvedValue(1);
  vi.mocked(prisma.$queryRaw).mockResolvedValue([row]);});
afterEach(()=>vi.unstubAllEnvs());
describe("Phase 4E3C4B2 shared SQL grant persistence",()=>{
 it("issues random opaque bearer, stores only its digest, and bounds lease lifetime",async()=>{
  const a=await createDurablePreviewGrant(identity);
  const b=await createDurablePreviewGrant(identity);
  expect(a).toMatch(/^dpg1\.[A-Za-z0-9_-]{43}$/);
  expect(a).not.toBe(b);
  expect(digestDurablePreviewGrant(a)).toHaveLength(64);
  const values=vi.mocked(prisma.$executeRaw).mock.calls[0].slice(1);
  expect(values[0]).toBe(digestDurablePreviewGrant(a));
  expect(JSON.stringify(values)).not.toContain(a);
  expect(values).toContain(identity.userId);
  expect(DURABLE_PREVIEW_GRANT_IDLE_MS).toBe(1_800_000);
  expect(DURABLE_PREVIEW_GRANT_ABSOLUTE_MS).toBe(43_200_000);
  const [expires, absolute, issuedAt] = values.slice(-3) as Date[];
  expect(expires!.getTime()-issuedAt!.getTime()).toBe(DURABLE_PREVIEW_GRANT_IDLE_MS);
  expect(absolute!.getTime()-issuedAt!.getTime()).toBe(DURABLE_PREVIEW_GRANT_ABSOLUTE_MS);
 });
 it("refuses malformed bearer and identity before DB access",async()=>{
  for(const token of ["", "dpv1."+"a".repeat(100),"dpg1."+"a".repeat(42),"dpg1."+"/".repeat(43)])
   expect(()=>digestDurablePreviewGrant(token)).toThrow();
  await expect(createDurablePreviewGrant({...identity,sourceVersion:0})).rejects.toThrow();
  expect(prisma.$executeRaw).not.toHaveBeenCalled();
 });
 it("only reads active matching owner/project/preview/floor and fails closed if missing",async()=>{
  const token=await createDurablePreviewGrant(identity);
  expect((await lookupDurablePreviewGrant(token)).userId).toBe(identity.userId);
  await checkDurablePreviewGrant(token,{...identity,sourceVersion:8},true);
  const check=vi.mocked(prisma.$queryRaw).mock.calls.at(-1)!;
  expect(check.slice(-2)).toEqual([timing.authorization.grantReuseMarginMs,timing.authorization.grantReuseMarginMs]);
  await expect(checkDurablePreviewGrant(token,{...identity,userId:"other"})).rejects.toThrow();
  await expect(checkDurablePreviewGrant(token,{...identity,sourceVersion:6})).rejects.toThrow();
  vi.mocked(prisma.$queryRaw).mockResolvedValueOnce([]);
  await expect(lookupDurablePreviewGrant(token)).rejects.toThrow();
 });
 it("uses atomic conditional SQL for renewal and scopes revocation",async()=>{
  const token=await createDurablePreviewGrant(identity);
  await renewDurablePreviewGrant(token,{...identity,sourceVersion:8});
  expect(prisma.$queryRaw).toHaveBeenCalled();
  vi.mocked(prisma.$queryRaw).mockResolvedValueOnce([]);
  await expect(renewDurablePreviewGrant(token,identity)).rejects.toThrow();
  await revokeDurablePreviewGrants(identity);
  const values=vi.mocked(prisma.$executeRaw).mock.calls.at(-1)?.slice(1);
  expect(values).toEqual([identity.userId,identity.buildProjectId,identity.previewId]);
 });
});

describe("GEN12K5 durable native response touch",()=>{
 const token="dpg1."+Buffer.alloc(32,7).toString("base64url");
 const query=vi.mocked(prisma.$queryRaw);
 it("rechecks every fresh response without updating the row, including concurrent module requests",async()=>{
   query.mockResolvedValue([{...row,renewalDue:false}]);
   await Promise.all(Array.from({length:24},()=>touchDurablePreviewGrant(token,identity)));
   expect(query).toHaveBeenCalledTimes(24);
   for(const call of query.mock.calls){
     const sql=Array.from(call[0] as TemplateStringsArray).join("?");
     expect(sql).toContain('SELECT');expect(sql).not.toContain('UPDATE');
     expect(sql).toContain('"revokedAt" IS NULL');expect(sql).toContain('"expiresAt">NOW()');
     expect(sql).toContain('"absoluteExpiresAt">NOW()');expect(sql).toContain('"sourceVersionFloor"<=');
     expect(sql).toContain(`LEAST("absoluteExpiresAt",NOW()+(?::bigint * INTERVAL '1 millisecond'))`);
     expect(call.slice(1)).toEqual([timing.authorization.grantTouchThresholdMs,digestDurablePreviewGrant(token),identity.userId,identity.buildProjectId,identity.previewId,identity.sourceVersion]);
   }
   expect(prisma.$executeRaw).not.toHaveBeenCalled();
 });
 it("uses the existing exact atomic renewal only when due",async()=>{
   query.mockResolvedValueOnce([{...row,renewalDue:true}]).mockResolvedValueOnce([row]);
   await touchDurablePreviewGrant(token,identity);
   expect(query).toHaveBeenCalledTimes(2);
   const sql=Array.from(query.mock.calls[1]![0] as TemplateStringsArray).join("?");
   expect(sql).toContain('UPDATE');expect(sql).toContain(`LEAST("absoluteExpiresAt",NOW()+(?::bigint * INTERVAL '1 millisecond'))`);
   expect(query.mock.calls[1]![1]).toBe(timing.authorization.grantIdleMs);
   expect(sql).toContain('"revokedAt" IS NULL');expect(sql).toContain('"expiresAt">NOW()');
   expect(sql).toContain('"absoluteExpiresAt">NOW()');expect(sql).toContain('"sourceVersionFloor"<=');
 });
 it("denies missing, revoked, foreign, malformed and regressed rows without attempting renewal",async()=>{
   for(const rows of [[],[{...row,revokedAt:new Date(),renewalDue:false}],[{...row,userId:"other",renewalDue:false}],
      [{...row,buildProjectId:"other",renewalDue:false}],[{...row,previewId:"other",renewalDue:false}],
      [{...row,sourceVersionFloor:8,renewalDue:false}],[row],[{...row,renewalDue:"false"}]]){
     query.mockResolvedValueOnce(rows);
     await expect(touchDurablePreviewGrant(token,identity)).rejects.toThrow();
   }
   expect(query).toHaveBeenCalledTimes(8);
   await expect(touchDurablePreviewGrant("bad",identity)).rejects.toThrow();
   await expect(touchDurablePreviewGrant(token,{...identity,sourceVersion:0})).rejects.toThrow();
   expect(query).toHaveBeenCalledTimes(8);
 });
 it("fails closed on database outage or revocation between due read and renewal",async()=>{
   query.mockRejectedValueOnce(Error("unavailable"));
   await expect(touchDurablePreviewGrant(token,identity)).rejects.toThrow();
   expect(query).toHaveBeenCalledTimes(1);
   query.mockResolvedValueOnce([{...row,renewalDue:true}]).mockResolvedValueOnce([]);
   await expect(touchDurablePreviewGrant(token,identity)).rejects.toThrow();
   expect(query).toHaveBeenCalledTimes(3);
 });
 it("leaves explicit editor renewal exact and unconditional on freshness",async()=>{
   await renewDurablePreviewGrant(token,identity);
   expect(query).toHaveBeenCalledTimes(1);
   expect(Array.from(query.mock.calls[0]![0] as TemplateStringsArray).join("?")).toContain('UPDATE');
 });
});
