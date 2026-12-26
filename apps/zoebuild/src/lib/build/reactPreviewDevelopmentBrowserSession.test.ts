import { ZOEBUILD_TIMING as timing } from "@zoeskoul/build-executor-contracts";
import {describe,expect,it,vi} from "vitest";
import {createDevelopmentPreviewBrowserSession,DEVELOPMENT_BROWSER_GRANT_RENEW_MS,DevelopmentBrowserSessionError} from "./reactPreviewDevelopmentBrowserSession";

import {createDevelopmentPreviewEditorLifecycle} from "./reactPreviewDevelopmentEditorLifecycle";

const project="project_test",previewId="preview_11111111-1111-4111-8111-111111111111";
const root=`/api/build/projects/${project}/preview`;
const documentUrl="https://p-me-ca978112ca.preview.test/";
const admissionUrl=documentUrl+".well-known/zoebuild/admit";
const challenge=`dpa1.${"a".repeat(43)}`;
const json=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status,headers:{"content-type":"application/json"}});
function fixture(){
  const fetchClient=vi.fn(async(path:string,init:RequestInit)=>{
    const body=JSON.parse(String(init.body));
    const version=body.sourceVersion;
    expect(body).toEqual({sourceVersion:version});
    expect(Number.isSafeInteger(version) && version > 0).toBe(true);
    if(path.endsWith("/development/start"))return json({ok:true,previewId,sourceVersion:version});
    if(path.endsWith("/development/read-access"))return json({ok:true,sourceVersion:version,documentUrl,basePath:documentUrl,
      admissionUrl,challengeToken:challenge,challengeExpiresInMs:timing.authorization.admissionChallengeMs});
    if(path.endsWith("/development/update"))return json({ok:true,action:"updated",sourceVersion:version});
    throw new Error("unexpected request");
  });
  return {fetchClient,session:createDevelopmentPreviewBrowserSession({buildProjectId:project,fetchClient})};
}
describe("native-origin development browser session",()=>{
  it("admits a saved revision without a token in its stable URL",async()=>{
    const {session,fetchClient}=fixture();const admitted=await session.start(7);
    expect(admitted).toMatchObject({previewId,sourceVersion:7,documentUrl,admissionUrl,admissionChallenge:challenge});
    expect(admitted.documentUrl).not.toMatch(/dpa1|dpg1|preview_/);
    expect(fetchClient.mock.calls.map(call=>call[0])).toEqual([`${root}/development/start`,`${root}/${previewId}/development/read-access`]);
  });
  it("keeps the same origin and admission session across a saved update",async()=>{
    const {session}=fixture();const first=await session.start(7);const second=await session.update(8);
    expect(second).toEqual({...first,sourceVersion:8});expect(session.renewalDue()).toBe(false);
  });
  it("renews the owner-authorized browser grant before its idle expiry without restarting the runtime",async()=>{
    let now=1_000;const {fetchClient}=fixture();
    const session=createDevelopmentPreviewBrowserSession({buildProjectId:project,fetchClient,now:()=>now});
    const first=await session.start(7);
    now+=DEVELOPMENT_BROWSER_GRANT_RENEW_MS-1;expect(session.renewalDue()).toBe(false);
    now+=1;expect(session.renewalDue()).toBe(true);
    const renewed=await session.renew();expect(renewed).toMatchObject({previewId,sourceVersion:7,grantIssuedAt:now});
    expect(session.renewalDue()).toBe(false);
    expect(fetchClient.mock.calls.filter(call=>call[0].endsWith("/development/start"))).toHaveLength(1);
    expect(fetchClient.mock.calls.filter(call=>call[0].endsWith("/development/read-access"))).toHaveLength(2);
    expect(first.documentUrl).toBe(renewed.documentUrl);
  });
  it("classifies a typed missing grant as a lost lease, not a missing project",async()=>{
    const {session,fetchClient}=fixture();await session.start(7);
    fetchClient.mockResolvedValueOnce(json({ok:false,code:"BUILD_PREVIEW_NOT_FOUND"},404));
    await expect(session.renew()).rejects.toMatchObject({code:"RESTART_REQUIRED",httpStatus:404});
    expect(session.snapshot()).toBeNull();
    await session.restart(7);
    fetchClient.mockResolvedValueOnce(json({ok:false,code:"BUILD_PROJECT_NOT_FOUND"},404));
    await expect(session.renew()).rejects.toMatchObject({code:"UNAVAILABLE",httpStatus:404});
  });
  it("restarts through a new owner-authorized admission and rejects regressions",async()=>{
    const {session}=fixture();await session.start(7);
    await expect(session.update(6)).rejects.toBeInstanceOf(DevelopmentBrowserSessionError);
    const restarted=await session.restart(7);expect(restarted.documentUrl).toBe(documentUrl);
  });
  it("reopens the latest saved revision after a normalized missing-lease update without replaying the update",async()=>{
    const {session,fetchClient}=fixture();
    const normal=fetchClient.getMockImplementation()!;
    const replacement="preview_22222222-2222-4222-8222-222222222222";
    let starts=0;
    fetchClient.mockImplementation(async(path,init)=>{
      if(path.endsWith("/update"))return json({ok:false,code:"BUILD_PREVIEW_NOT_FOUND",message:"private upstream text"},404);
      if(path.endsWith("/start")&&++starts===2)return json({ok:true,previewId:replacement,sourceVersion:JSON.parse(String(init.body)).sourceVersion});
      return normal(path,init);
    });
    const onDocument=vi.fn(),onFailure=vi.fn(),recoveryDelay=vi.fn(async()=>{});
    const lifecycle=createDevelopmentPreviewEditorLifecycle({controller:session,onDocument,onFailure,onWaiting:vi.fn(),recoveryDelay,maxRecoveryAttempts:0});
    try{
      lifecycle.savedRevision(7,true);
      await vi.waitFor(()=>expect(lifecycle.readyDocument()?.sourceVersion).toBe(7));
      lifecycle.savedRevision(8,true);
      expect(lifecycle.readyDocument()).toBeNull();
      await vi.waitFor(()=>expect(lifecycle.readyDocument()).toMatchObject({sourceVersion:8,previewId:replacement}));
      expect(fetchClient.mock.calls.map(call=>call[0])).toEqual([
        `${root}/development/start`,`${root}/${previewId}/development/read-access`,
        `${root}/${previewId}/development/update`,`${root}/development/start`,
        `${root}/${replacement}/development/read-access`,
      ]);
      expect(onFailure).not.toHaveBeenCalled();expect(recoveryDelay).not.toHaveBeenCalled();
    }finally{lifecycle.dispose();}
  });
  it.each(["BUILD_PROJECT_NOT_FOUND","NOT_FOUND"])("does not treat %s as a planned lease restart",async(code)=>{
    const {session,fetchClient}=fixture();await session.start(7);
    fetchClient.mockResolvedValueOnce(json({ok:false,code},404));
    await expect(session.update(8)).rejects.toMatchObject({code:"UNAVAILABLE",httpStatus:404});
    expect(session.snapshot()).toBeNull();
  });
  it.each(["PREVIEW_STORAGE_CAPACITY_REQUIRED","PREVIEW_STORAGE_DATABASE_UNAVAILABLE","PREVIEW_WORKSPACE_PERMISSIONS"])(
    "keeps %s out of source reconciliation and slot retries",async code=>{
      const {session,fetchClient}=fixture();
      fetchClient.mockResolvedValueOnce(json({ok:false,code,message:"private"},503));
      await expect(session.start(7)).rejects.toMatchObject({code,httpStatus:503,preAllocationCapacity:false,
        message:expect.not.stringContaining("private")});
      expect(session.snapshot()).toBeNull();
    });
  it("does not reclassify a missing initial admission as a stale lease",async()=>{
    const {session,fetchClient}=fixture();
    fetchClient.mockResolvedValueOnce(json({ok:false,code:"BUILD_PREVIEW_NOT_FOUND"},404));
    await expect(session.start(7)).rejects.toMatchObject({code:"UNAVAILABLE",httpStatus:404});
  });
  it("polls only explicit pending origin admission, without restarting the Runner",async()=>{
    vi.useFakeTimers();try{
      const {fetchClient,session}=fixture();
      const normal=fetchClient.getMockImplementation()!;let reads=0;
      fetchClient.mockImplementation(async(path,init)=>path.endsWith("/read-access")&&++reads===1?json({ok:false,code:"BUILD_PREVIEW_ORIGIN_PROVISIONING"},202):normal(path,init));
      const start=session.start(7);await vi.advanceTimersByTimeAsync(1600);expect((await start).documentUrl).toBe(documentUrl);
      expect(fetchClient.mock.calls.filter(call=>call[0].endsWith("/start"))).toHaveLength(1);expect(reads).toBe(2);
    }finally{vi.useRealTimers();}
  });
  it("stops lifecycle recovery when Fly capacity is exhausted",async()=>{
    const {fetchClient,session}=fixture(), normal=fetchClient.getMockImplementation()!;
    const requestId="12345678-1234-1234-1234-123456789abc";
    fetchClient.mockImplementation(async(path,init)=>path.endsWith("/read-access")?json({ok:false,code:"FLY_PREVIEW_CAPACITY_FULL",requestId},503):normal(path,init));
    const onFailure=vi.fn(),recoveryDelay=vi.fn(async()=>{});
    const lifecycle=createDevelopmentPreviewEditorLifecycle({controller:session,onDocument:vi.fn(),onFailure,onWaiting:vi.fn(),recoveryDelay,maxRecoveryAttempts:5});
    try{
      lifecycle.savedRevision(7,true);
      await vi.waitFor(()=>expect(onFailure).toHaveBeenCalledTimes(1));
      expect(onFailure.mock.calls[0][0]).toMatchObject({code:"FLY_PREVIEW_CAPACITY_FULL",httpStatus:503,requestId});
      expect(fetchClient.mock.calls.filter(call=>call[0].endsWith("/read-access"))).toHaveLength(1);
      expect(recoveryDelay).not.toHaveBeenCalled();
    }finally{lifecycle.dispose();}
  });
  it("waits on typed preview slot capacity without immediate restart",async()=>{
    const fetchClient=vi.fn(async()=>json({ok:false,code:"BUILD_PREVIEW_CAPACITY",message:"private"},429));
    const session=createDevelopmentPreviewBrowserSession({buildProjectId:project,fetchClient});
    const onFailure=vi.fn(),onCapacityWaiting=vi.fn(),lifecycle=createDevelopmentPreviewEditorLifecycle({controller:session,onDocument:vi.fn(),onWaiting:vi.fn(),onFailure,onCapacityWaiting});
    try{lifecycle.savedRevision(7,true);await vi.waitFor(()=>expect(onCapacityWaiting).toHaveBeenCalledOnce());
      expect(lifecycle.snapshot().phase).toBe("waiting-for-capacity");
      expect(onFailure).not.toHaveBeenCalled();expect(fetchClient).toHaveBeenCalledOnce();
    }finally{lifecycle.dispose();}
  });
  it("denies the owner limit immediately with explicit stop guidance",async()=>{
    const fetchClient=vi.fn(async()=>json({ok:false,code:"BUILD_PREVIEW_OWNER_LIMIT",message:"private"},429));
    const session=createDevelopmentPreviewBrowserSession({buildProjectId:project,fetchClient});
    const error=await session.start(7).catch(value=>value);
    expect(error).toMatchObject({code:"BUILD_PREVIEW_OWNER_LIMIT",httpStatus:429,preAllocationCapacity:false});
    expect(error.message).toContain("Stop preview");
    expect(error.message).not.toContain("private");
    expect(fetchClient).toHaveBeenCalledOnce();
  });
  it("preserves typed infrastructure failures without remote text",async()=>{
    const fetchClient=vi.fn(async()=>json({ok:false,code:"RUNNER_DISK_LOW",message:"secret"},503));
    const error=await createDevelopmentPreviewBrowserSession({buildProjectId:project,fetchClient}).start(7).catch(value=>value);
    expect(error).toMatchObject({code:"RUNNER_DISK_LOW"});expect(error.message).not.toContain("secret");
  });
});

it("retains only the safe support request ID for read-access failure",async()=>{
 const {session,fetchClient}=fixture();const normal=fetchClient.getMockImplementation()!;
 const requestId="12345678-1234-1234-1234-123456789abc";
 fetchClient.mockImplementation(async(path,init)=>path.endsWith("/read-access")?json({ok:false,code:"BUILD_PREVIEW_UNAVAILABLE",message:"private upstream text",requestId},503):normal(path,init));
 const error=await session.start(7).catch(value=>value);
 expect(error).toMatchObject({code:"UNAVAILABLE",httpStatus:503,requestId,sourceVersion:7});expect(error.message).not.toContain("private upstream text");
});

// These tests exercise the real controller, not a second recovery implementation.
it("cancels a hung read-access request on controller disposal, without replaying admission",async()=>{
  const {fetchClient,session}=fixture(),normal=fetchClient.getMockImplementation()!;
  let observed:AbortSignal|undefined;
  fetchClient.mockImplementation(async(path,init)=>{
    if(!path.endsWith("/read-access"))return normal(path,init);
    observed=init.signal??undefined;
    return new Promise<Response>(()=>{});
  });
  const result=session.start(7).catch(error=>error);
  await vi.waitFor(()=>expect(observed).toBeDefined());
  session.close();
  expect(await result).toMatchObject({code:"CLOSED"});
  expect(observed?.aborted).toBe(true);
  expect(session.snapshot()).toBeNull();
  expect(fetchClient).toHaveBeenCalledTimes(2);
});
it("does not let a stalled read-access response exceed the original provisioning deadline",async()=>{
  vi.useFakeTimers();
  try{
    const {fetchClient,session}=fixture(),normal=fetchClient.getMockImplementation()!;
    let reads=0,observed:AbortSignal|undefined;
    fetchClient.mockImplementation(async(path,init)=>{
      if(!path.endsWith("/read-access"))return normal(path,init);
      observed=init.signal??undefined;
      if(++reads===1)return json({ok:false,code:"BUILD_PREVIEW_ORIGIN_PROVISIONING"},202);
      return new Promise<Response>(()=>{});
    });
    const result=session.start(7).catch(error=>error);
    await vi.advanceTimersByTimeAsync(timing.startup.originProvisionPollMs+100);
    expect(reads).toBe(2);
    await vi.advanceTimersByTimeAsync(timing.startup.originProvisionDeadlineMs-timing.startup.originProvisionPollMs-100);
    expect(await result).toMatchObject({code:"UNAVAILABLE"});
    expect(observed?.aborted).toBe(true);
    expect(session.snapshot()).toBeNull();
    expect(fetchClient).toHaveBeenCalledTimes(3);
  }finally{vi.useRealTimers();}
});
it.each([401,403])("does not restart a preview after authenticated editor API denial %s",async(status)=>{
  const {fetchClient,session}=fixture(),normal=fetchClient.getMockImplementation()!;
  fetchClient.mockImplementation(async(path,init)=>path.endsWith("/read-access")?json({ok:false,code:"DENIED",message:"private upstream text"},status):normal(path,init));
  const onFailure=vi.fn(),onDocument=vi.fn(),recoveryDelay=vi.fn(async()=>{});
  const lifecycle=createDevelopmentPreviewEditorLifecycle({controller:session,onFailure,onDocument,onWaiting:vi.fn(),recoveryDelay});
  try{
    lifecycle.savedRevision(7,true);
    await vi.waitFor(()=>expect(onFailure).toHaveBeenCalledTimes(1));
    expect(onFailure.mock.calls[0][0]).toMatchObject({code:"ACCESS_DENIED",httpStatus:status});
    expect(onFailure.mock.calls[0][0].message).not.toContain("private upstream text");
    expect(onDocument).not.toHaveBeenCalled();expect(recoveryDelay).not.toHaveBeenCalled();
    expect(fetchClient).toHaveBeenCalledTimes(2);
  }finally{lifecycle.dispose();}
});

it("stops automatic recovery on a denied grant renewal",async()=>{
  const {fetchClient}=fixture();
  let now=1_000;
  const session=createDevelopmentPreviewBrowserSession({buildProjectId:project,fetchClient,now:()=>now});
  const onFailure=vi.fn(),onDocument=vi.fn(),recoveryDelay=vi.fn(async()=>{});
  const lifecycle=createDevelopmentPreviewEditorLifecycle({controller:session,onFailure,onDocument,onWaiting:vi.fn(),recoveryDelay});
  try{
    lifecycle.savedRevision(7,true);
    await vi.waitFor(()=>expect(lifecycle.readyDocument()?.sourceVersion).toBe(7));
    now+=DEVELOPMENT_BROWSER_GRANT_RENEW_MS;
    fetchClient.mockResolvedValueOnce(json({ok:false,code:"DENIED"},403));
    await lifecycle.renewIfDue();
    expect(onFailure).toHaveBeenCalledTimes(1);
    expect(onFailure.mock.calls[0][0]).toMatchObject({code:"ACCESS_DENIED",httpStatus:403});
    expect(lifecycle.readyDocument()).toBeNull();
    expect(recoveryDelay).not.toHaveBeenCalled();
    expect(fetchClient).toHaveBeenCalledTimes(3);
  }finally{lifecycle.dispose();}
});
