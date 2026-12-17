import {describe,expect,it,vi} from "vitest";
import {advanceFlyRetirement,createFlyRetirementApi,type FlyProvisionConfig} from "./reactPreviewFlyProvisionCore";
import {nativePreviewProjectLabel} from "./reactPreviewApplicationOrigin";

const projectId="project_retirement_fixture";
const appName=nativePreviewProjectLabel(projectId);
const image="registry.fly.io/zoebuild-preview@sha256:"+"a".repeat(64);
const config:FlyProvisionConfig & Required<Pick<FlyProvisionConfig,"retirementOperationId"|"retirementPhase">>={
 schemaVersion:1,hostname:appName+".fly.dev",organizationId:123,organizationSlug:"zoeskoul",
 operationId:"11111111-1111-4111-8111-111111111111",image,region:"ord",
 receiverOrigin:"https://preview-transport.zoeskoul.com",phase:"proof",appReceiptId:"app-immutable-1",
 appNumericId:456,machineId:"machine1",retirementOperationId:"22222222-2222-4222-8222-222222222222",
 retirementPhase:"requested",leaseUntil:120000,
};
const row={id:"resource1",buildProjectId:projectId,providerRef:"app-immutable-1",secretRef:"zoebuild-secret:v1:fixture",config};
const app={id:"app-immutable-1",internal_numeric_id:456,name:appName,volume_count:0,organization:{internal_numeric_id:123,slug:"zoeskoul"}};
const machine={id:"machine1",state:"stopped",region:"ord",config:{metadata:{zoebuild_origin:config.operationId}},image_ref:{digest:"sha256:"+"a".repeat(64)}};

describe("Fly preview retirement fencing",()=>{
 it("persists the destructive attempt before deleting and completes only after observed absence",async()=>{
  const checkpoint=vi.fn(),destroy=vi.fn();
  await expect(advanceFlyRetirement(row,{observe:async()=>({state:"present",app,machines:[]}),destroy,checkpoint,now:()=>1000})).resolves.toBe("pending");
  expect(checkpoint).toHaveBeenCalledOnce();
  expect(checkpoint.mock.invocationCallOrder[0]).toBeLessThan(destroy.mock.invocationCallOrder[0]!);
  expect((checkpoint.mock.calls[0]![0] as FlyProvisionConfig).retirementPhase).toBe("delete-sent");
  const sent={...config,retirementPhase:"delete-sent" as const,retirementAttemptedAt:1000};
  expect((checkpoint.mock.calls[0]![0] as FlyProvisionConfig).leaseUntil).toBe(120000);
  await expect(advanceFlyRetirement({...row,config:sent},{observe:async()=>({state:"absent"}),destroy,checkpoint,now:()=>2000})).resolves.toBe("pending");
  const absent={...sent,retirementAbsentSince:2000};
  await expect(advanceFlyRetirement({...row,config:absent},{observe:async()=>({state:"absent"}),destroy,checkpoint,now:()=>31999})).resolves.toBe("pending");
  await expect(advanceFlyRetirement({...row,config:absent},{observe:async()=>({state:"absent"}),destroy,checkpoint,now:()=>32000})).resolves.toBe("retired");
  expect((checkpoint.mock.calls.at(-1)![0] as FlyProvisionConfig).retirementPhase).toBe("remote-absent");
  expect(destroy).toHaveBeenCalledOnce();
 });

 it("stops and removes the exact Machine before deleting its app, observing between steps",async()=>{
  let current:FlyProvisionConfig={...config},now=1000;
  let machines:unknown[]=[{...machine,state:"started"}];
  const stopMachine=vi.fn(async()=>{expect(current.retirementAttemptedAt).toBe(now);});
  const destroyMachine=vi.fn(async()=>{expect(current.retirementAttemptedAt).toBe(now);});
  const destroy=vi.fn(async()=>{expect(machines).toEqual([]);});
  const port={observe:async()=>({state:"present" as const,app,machines}),stopMachine,destroyMachine,destroy,checkpoint:async(next:FlyProvisionConfig)=>{current=next;},now:()=>now};
  const advance=()=>advanceFlyRetirement({...row,config:current as typeof config},port);
  await advance();expect(stopMachine).toHaveBeenCalledWith(appName,"machine1");expect(destroyMachine).not.toHaveBeenCalled();
  now=31000;machines=[{...machine,state:"stopping"}];await advance();expect(destroy).not.toHaveBeenCalled();expect(destroyMachine).not.toHaveBeenCalled();
  machines=[machine];await advance();expect(destroyMachine).toHaveBeenCalledWith(appName,"machine1");expect(destroy).not.toHaveBeenCalled();
  now=60999;machines=[];await advance();expect(destroy).not.toHaveBeenCalled();
  now=61000;await advance();expect(destroy).toHaveBeenCalledOnce();
 });
 it("does not mutate a foreign, mounted or unknown-state Machine",async()=>{
  const stopMachine=vi.fn(),destroyMachine=vi.fn(),destroy=vi.fn(),checkpoint=vi.fn();
  for(const candidate of [{...machine,id:"foreign"},{...machine,state:"unknown"},{...machine,config:{...machine.config,mounts:[{}]}}]){
   await expect(advanceFlyRetirement(row,{observe:async()=>({state:"present",app,machines:[candidate]}),stopMachine,destroyMachine,destroy,checkpoint})).rejects.toThrow();
  }
  expect(stopMachine).not.toHaveBeenCalled();expect(destroyMachine).not.toHaveBeenCalled();expect(destroy).not.toHaveBeenCalled();expect(checkpoint).not.toHaveBeenCalled();
 });
 it("refuses a replacement app, foreign organization or cross-project hostname",async()=>{
  const destroy=vi.fn(),checkpoint=vi.fn();
  await expect(advanceFlyRetirement(row,{observe:async()=>({state:"present",app:{...app,id:"replacement"},machines:[machine]}),destroy,checkpoint})).rejects.toThrow("FLY_ORIGIN_PROVISIONING_UNAVAILABLE");
  await expect(advanceFlyRetirement(row,{observe:async()=>({state:"present",app:{...app,organization:{...app.organization,internal_numeric_id:999}},machines:[machine]}),destroy,checkpoint})).rejects.toThrow("FLY_ORIGIN_PROVISIONING_UNAVAILABLE");
  await expect(advanceFlyRetirement({...row,buildProjectId:"foreign_project"},{observe:async()=>({state:"absent"}),destroy,checkpoint})).rejects.toThrow("FLY_ORIGIN_PROVISIONING_UNAVAILABLE");
  expect(destroy).not.toHaveBeenCalled();
 });
});

describe("provider absence evidence",()=>{
 it("rejects a lone 404 when the organization still lists the app",async()=>{
  const request=vi.fn<typeof fetch>()
    .mockResolvedValueOnce(new Response(null,{status:404}))
    .mockResolvedValueOnce(Response.json({total_apps:1,apps:[{id:app.id,name:appName}]}));
  await expect(createFlyRetirementApi("FlyV1 fixture",request).observe(appName,{organizationSlug:"zoeskoul",appId:app.id})).rejects.toThrow("FLY_ORIGIN_PROVISIONING_UNAVAILABLE");
 });
 it("requires a complete organization inventory",async()=>{
  for(const listing of [{total_apps:1,apps:[]},{total_apps:0,apps:[]}]){
   const request=vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(null,{status:404})).mockResolvedValueOnce(Response.json(listing));
   const result=createFlyRetirementApi("FlyV1 fixture",request).observe(appName,{organizationSlug:"zoeskoul",appId:app.id});
   if(listing.total_apps)await expect(result).rejects.toThrow("FLY_ORIGIN_PROVISIONING_UNAVAILABLE");
   else await expect(result).resolves.toEqual({state:"absent"});
  }
 });
 it("never clears a resource on unauthorized lookup",async()=>{
  const request=vi.fn<typeof fetch>().mockResolvedValue(new Response(null,{status:401}));
  await expect(createFlyRetirementApi("FlyV1 fixture",request).observe(appName,{organizationSlug:"zoeskoul",appId:app.id})).rejects.toThrow("FLY_ORIGIN_PROVISIONING_UNAVAILABLE");
  expect(request).toHaveBeenCalledOnce();
 });
 it("does not destroy an app with unexpected volumes or a foreign machine",async()=>{
  const destroy=vi.fn(),checkpoint=vi.fn();
  for(const observed of [{app:{...app,volume_count:1},machines:[machine]},{app,machines:[{...machine,id:"foreign"}]}]){
   await expect(advanceFlyRetirement(row,{observe:async()=>({state:"present",...observed}),destroy,checkpoint})).rejects.toThrow("FLY_ORIGIN_PROVISIONING_UNAVAILABLE");
  }
  expect(destroy).not.toHaveBeenCalled();
 });
});
