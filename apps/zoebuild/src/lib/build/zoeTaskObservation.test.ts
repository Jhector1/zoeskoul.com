import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {renewBuilderSessionOnce, ZOEBUILD_SESSION_RENEWED_EVENT} from "../auth/useBuilderSessionContinuity";
import {createZoeAssistantRequestControl, zoeComposerAvailability} from "./zoeAssistantRequestControl";
import {readZoeAgentExecution} from "./zoeAgentExecution";
import {submitFreshZoeEditorCommand} from "./zoeFreshEditorSubmission";
import {observeZoeTasks, SNAPSHOT_TIMEOUT_MS, type ZoeTaskSnapshot} from "./zoeTaskObservation";

const id = "12345678-1234-4234-8234-123456789abc";
const idle = {ok:true, tasks:[], sourceVersion:4, executionState:"idle", executionId:null};
const active = {...idle, executionState:"running", executionId:id};
const url = "/api/build/projects/p/assistant/tasks";
const controllers: AbortController[] = [];
const advance = (ms=1) => vi.advanceTimersByTimeAsync(ms);

// Use the same durable projection as GET /assistant/tasks. Only the database
// result rows are fixtures. An interrupted worker may leave a resumable draft.
async function snapshot(status?:string, errorCode:string|null=null) {
  const rows=status?[{id,status,errorCode,updatedAt:new Date(),progressRevision:"1",progressStage:null,
    continuationRequested:false,autoApplyRequested:false}]:[];
  const client={$queryRaw:async()=>rows} as unknown as Parameters<typeof readZoeAgentExecution>[0]["client"];
  const execution=await readZoeAgentExecution({client,buildProjectId:"p",userId:"owner"});
  const tasks=errorCode==="AGENT_RECOVERY_AUTHORIZATION_REQUIRED"
    ? [{id,sourceVersion:4,phase:"working",updatedAt:new Date().toISOString(),resumable:true,nextStep:2,stagedFileCount:1}]
    : [];
  return {ok:true,sourceVersion:status==="succeeded"?5:4,tasks,executionState:execution.state,
    executionRevision:execution.revision,executionId:execution.executionId};
}

function stream() {
  let writer!: ReadableStreamDefaultController<Uint8Array>;
  const canceled = vi.fn();
  const response = new Response(new ReadableStream({start(controller){writer=controller;}, cancel:canceled}),
    {headers:{"Content-Type":"text/event-stream"}});
  return {response, canceled, disconnect:()=>writer.error(Error("connection lost")),
    send:(data:unknown)=>writer.enqueue(new TextEncoder().encode(`event: snapshot\ndata: ${JSON.stringify(data)}\n\n`))};
}

function observe(request:typeof fetch, renew=async()=>false) {
  const controller = new AbortController();
  controllers.push(controller);
  const states: string[] = [];
  let recovering=false;
  let last: ZoeTaskSnapshot | undefined;
  const retry=observeZoeTasks({projectId:"p",signal:controller.signal,limits:{snapshot:0,watch:0},request,renew,
    onUnavailable(){recovering=true;},
    onSnapshot(data){recovering=false;last=data;states.push(data.executionState);},
  });
  return {states, controller, retry, get last(){return last;}, get recovering(){return recovering;},
    policy:(receiptPending=false)=>zoeComposerAvailability({local:null,applying:false,ready:true,submitting:false,
      stopRequested:false,recovering,receiptPending,recoveredState:last?.executionState,recoveredId:last?.executionId})};
}

beforeEach(()=>{vi.useFakeTimers();});
afterEach(()=>{
  for (const controller of controllers.splice(0)) controller.abort();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("saved execution discovery and editor admission",()=>{
  it("permits explicit submission before discovery and reads no saved execution before opening a watch",async()=>{
    const watch=stream();
    const request=vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(await snapshot())).mockResolvedValueOnce(watch.response);
    const editor=observe(request);
    expect(editor.last).toBeUndefined();
    expect(editor.policy().canSubmit).toBe(true);
    await advance();
    expect(request.mock.calls.map(([path])=>path)).toEqual([url,url+"?watch=1"]);
    expect(editor.states).toEqual(["idle"]);
    expect(editor.policy()).toEqual({phase:null,canSubmit:true});
  });

  it.each(["succeeded","failed","canceled","interrupted"])("accepts immediate follow-ups when the execution ended (%s)",async status=>{
    const watch=stream();
    const editor=observe(vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(active)).mockResolvedValueOnce(watch.response));
    await advance();
    expect(editor.policy()).toEqual({phase:"generating",canSubmit:false});
    watch.send(status==="interrupted"
      ? await snapshot("failed","AGENT_RECOVERY_AUTHORIZATION_REQUIRED")
      : await snapshot(status));
    await advance();
    expect(editor.policy()).toEqual({phase:null,canSubmit:true});
    expect(editor.states).toEqual(["running","idle"]);
    expect(watch.canceled).not.toHaveBeenCalled();
    if(status==="interrupted")expect(editor.last?.tasks[0]?.resumable).toBe(true);
    if(status==="succeeded")expect(editor.last?.sourceVersion).toBe(5);
  });

  it.each([503,404,403])("keeps status unknown through HTTP %i then recovers without a page refresh",async status=>{
    const request=vi.fn<typeof fetch>().mockImplementation(async()=>new Response(null,{status}));
    const editor=observe(request);
    await advance();
    expect(editor.states).toEqual([]);
    expect(editor.recovering).toBe(true);
    expect(editor.policy(true)).toEqual({phase:null,canSubmit:true});
    request.mockResolvedValueOnce(Response.json(idle));
    await advance(10_001);
    expect(editor.last).toMatchObject(idle);
  });

  it("bounds a hung snapshot and ignores a transport that resolves after cancellation",async()=>{
    let resolve!:(r:Response)=>void;
    const watch=stream();
    const request=vi.fn<typeof fetch>().mockReturnValueOnce(new Promise(r=>{resolve=r;})).mockResolvedValueOnce(watch.response);
    const editor=observe(request);
    await advance(SNAPSHOT_TIMEOUT_MS+1);
    expect(request.mock.calls[0]![1]?.signal?.aborted).toBe(true);
    expect(editor.recovering).toBe(true);
    watch.send(active);
    resolve(Response.json(idle));
    await advance();
    expect(editor.states).toEqual(["running"]);
  });

  it("cancels a connected stream missing its first frame and obtains a terminal snapshot",async()=>{
    const watch=stream();
    const request=vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(active)).mockResolvedValueOnce(watch.response)
      .mockResolvedValueOnce(Response.json(idle));
    const editor=observe(request);
    await advance(SNAPSHOT_TIMEOUT_MS+5);
    expect(watch.canceled).toHaveBeenCalledOnce();
    expect(editor.states).toEqual(["running","idle"]);
    expect(editor.policy().canSubmit).toBe(true);
  });

  it("rejects malformed snapshots and drops stale Stop targets without inferring idle",async()=>{
    const watch=stream();
    const request=vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(active)).mockResolvedValueOnce(watch.response)
      .mockResolvedValueOnce(Response.json({...idle,tasks:[null]}));
    const editor=observe(request);
    await advance();
    watch.send({...active,executionId:"invalid"});
    await advance(5);
    expect(editor.states).toEqual(["running"]);
    expect(editor.recovering).toBe(true);
    expect(editor.policy()).toEqual({phase:null,canSubmit:true});
  });

  it("falls back when a previously active stream goes silent after its first snapshot",async()=>{
    const watch=stream();
    const request=vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(active)).mockResolvedValueOnce(watch.response)
      .mockResolvedValueOnce(Response.json(idle));
    const editor=observe(request);
    await advance();
    watch.send(active);
    await advance(20_010);
    expect(watch.canceled).toHaveBeenCalledOnce();
    expect(editor.states).toEqual(["running","running","idle"]);
  });

  it("lets Retry skip a transient backoff without replaying a command",async()=>{
    const request=vi.fn<typeof fetch>().mockRejectedValueOnce(Error("offline")).mockRejectedValueOnce(Error("offline"))
      .mockResolvedValueOnce(Response.json(idle));
    const editor=observe(request);
    await advance(5);
    expect(editor.recovering).toBe(true);
    editor.retry(true);
    await advance(5);
    expect(editor.states).toEqual(["idle"]);
    expect(request.mock.calls.map(([path])=>path)).toEqual([url,url+"?watch=1",url]);
  });

  it("recovers from a disconnected watch and honors Retry-After across a manual retry",async()=>{
    const watch=stream();
    const request=vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(idle)).mockResolvedValueOnce(watch.response)
      .mockResolvedValueOnce(new Response(null,{status:429,headers:{"Retry-After":"30"}}))
      .mockResolvedValueOnce(new Response(null,{status:429,headers:{"Retry-After":"45"}}))
      .mockResolvedValueOnce(Response.json(idle));
    const editor=observe(request);
    await advance();
    watch.send(active);
    await advance();
    watch.disconnect();
    await advance(10_005);
    editor.retry(true);
    await advance(19_000);
    expect(request).toHaveBeenCalledTimes(4);
    expect(editor.last).toMatchObject(active);
    await advance(1000);
    expect(editor.states).toEqual(["idle","running","idle"]);
  });

  it("renews through Accounts on 401 and retries only the authenticated task read",async()=>{
    const browser=Object.assign(new EventTarget(),{location:{pathname:"/en/projects/p"}});
    vi.stubGlobal("window",browser);
    const session={authenticated:true,user:{id:"owner",name:null,email:null,image:null},roles:[],capabilities:[],
      onboarding:{status:"completed",version:1,learnerDepartments:[],teacherDepartments:[]}};
    const central=vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(session));
    vi.stubGlobal("fetch",central);
    const request=vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(null,{status:401}))
      .mockResolvedValueOnce(Response.json(idle)).mockResolvedValueOnce(stream().response);
    const editor=observe(request,async()=>!!(await renewBuilderSessionOnce())?.authenticated);
    browser.addEventListener(ZOEBUILD_SESSION_RENEWED_EVENT,()=>editor.retry(true));
    await advance(5);
    expect(central).toHaveBeenCalledExactlyOnceWith("/api/auth/handoff/renew",expect.objectContaining({method:"POST",credentials:"same-origin"}));
    expect(request.mock.calls.map(([path])=>path)).toEqual([url,url,url+"?watch=1"]);
    expect(editor.states).toEqual(["idle"]);
    expect(editor.recovering).toBe(false);
  });

  it("backs off after a repeated 401 and keeps a real local operation locked during recovery",async()=>{
    const renew=vi.fn(async()=>true);
    const request=vi.fn<typeof fetch>().mockImplementation(async()=>new Response(null,{status:401}));
    const editor=observe(request,renew);
    await advance(100);
    expect(renew).toHaveBeenCalledOnce();
    expect(request).toHaveBeenCalledTimes(2);
    expect(editor.states).toEqual([]);
    expect(zoeComposerAvailability({local:"saving",applying:false,submitting:true,ready:true,stopRequested:false,
      recovering:editor.recovering,receiptPending:true})).toEqual({phase:"saving",canSubmit:false});
  });

  it("does not publish late data from a previous project",async()=>{
    let release!:(r:Response)=>void;
    const old=observe(()=>new Promise(r=>{release=r;}));
    await advance();
    old.controller.abort();
    release(Response.json(active));
    await advance();
    expect(old.states).toEqual([]);
    expect(old.recovering).toBe(false);
  });

  it("preserves the same admission ID after losing both the command and receipt responses",async()=>{
    const storage=new Map<string,string>();
    const calls:string[]=[];
    const transport=vi.fn<typeof fetch>(async(_,init)=>{
      if(init?.method!=="POST") throw Error("offline");
      const {operationId}=JSON.parse(String(init.body));
      calls.push(operationId);
      if(calls.length===1) throw Error("lost response");
      return Response.json({ok:true,receipt:{executionId:operationId,submissionStatus:"queued"}},{status:202});
    });
    vi.stubGlobal("fetch",transport);
    const send=()=>submitFreshZoeEditorCommand({storage:{getItem:k=>storage.get(k)??null,setItem:(k,v)=>{storage.set(k,v);},
      removeItem:k=>{storage.delete(k);}},projectId:"p",sourceVersion:4,prompt:"Change title",previousInstructions:[],
      conversation:[],autoApplyVerified:true,control:createZoeAssistantRequestControl(),stillCurrent:()=>true});
    await expect(send()).rejects.toMatchObject({code:"GENERATION_COMMAND_UNCONFIRMED"});
    await expect(send()).resolves.toEqual({executionId:calls[0],status:"queued"});
    expect(calls).toEqual([calls[0],calls[0]]);
  });

  it("leaves concurrent work in another tab to atomic admission when status is unknown",async()=>{
    const editor=observe(async()=>{throw Error("offline");});
    await advance();
    expect(editor.policy().canSubmit).toBe(true);
    const storage=new Map<string,string>();
    const transport=vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({code:"GENERATION_SUBMISSION_ACTIVE"},{status:409}))
      .mockResolvedValueOnce(new Response(null,{status:404}));
    vi.stubGlobal("fetch",transport);
    await expect(submitFreshZoeEditorCommand({storage:{getItem:k=>storage.get(k)??null,setItem:(k,v)=>{storage.set(k,v);},
      removeItem:k=>{storage.delete(k);}},projectId:"p",sourceVersion:4,prompt:"Change title",previousInstructions:[],
      conversation:[],autoApplyVerified:true,control:createZoeAssistantRequestControl(),stillCurrent:()=>true}))
      .rejects.toMatchObject({code:"GENERATION_SUBMISSION_ACTIVE",status:409});
    expect(transport.mock.calls.map(([,init])=>init?.method??"GET")).toEqual(["POST","GET"]);
    expect(String(transport.mock.calls[1]![0])).toContain(JSON.parse(String(transport.mock.calls[0]![1]?.body)).operationId);
  });
});
