import { beforeEach,describe,expect,it,vi } from "vitest";
const mocks=vi.hoisted(()=>({owner:vi.fn(),find:vi.fn(),read:vi.fn(),put:vi.fn(),replace:vi.fn(),runner:vi.fn(),remoteRead:vi.fn(),remoteWrite:vi.fn()}));
vi.mock("server-only",()=>({}));
vi.mock("@zoeskoul/storage-client/client",()=>({readThumbnail:mocks.remoteRead,writeThumbnail:mocks.remoteWrite}));
vi.mock("./projectThumbnailWrite",()=>({withOwnedThumbnailWrite:async(_client:unknown,_scope:unknown,_sha:string,write:(id:string)=>Promise<void>)=>write("12345678-1234-4234-8234-123456789abc")}));
vi.mock("./currentBuildAccess",()=>({loadCurrentBuildAccessSnapshot:mocks.owner}));
vi.mock("@zoeskoul/platform-server/prisma",()=>({prisma:{buildProject:{findFirst:mocks.find}}}));
vi.mock("./cloudflareR2MediaServer",()=>({createZoeBuildPrivateR2ThumbnailStore:()=>({read:mocks.read,putIfAbsent:mocks.put,replace:mocks.replace})}));
vi.mock("@/lib/server/runnerActorKey",()=>({requireRunnerActorKey:async()=>"u:"+"a".repeat(64)}));
vi.mock("@zoeskoul/platform-server/server/runnerClient",()=>({runnerPost:mocks.runner}));
vi.mock("./reactPreviewServer",()=>({ReactPreviewRequestError:class extends Error{constructor(readonly code:string,message:string,readonly status:number){super(message);}}}));
import {captureProjectThumbnail,readProjectThumbnail,readProjectThumbnailDisplay,thumbnailKey} from "./projectThumbnail";
const req=new Request("http://localhost:3004");
const jpeg=Buffer.from([255,216,255,192,0,11,8,2,208,5,0,1,1,17,0,255,218,0,8,1,1,0,0,63,0,1,255,217]);
const project="project_test", preview="preview_11111111-1111-4111-8111-111111111111";
const capture=()=>captureProjectThumbnail(req,project,preview,3);
beforeEach(()=>{
  vi.resetAllMocks();
  mocks.owner.mockResolvedValue({userId:"owner_a",entitlements:[]});
  mocks.find.mockResolvedValue({codeProject:{currentVersion:3}});
  mocks.read.mockResolvedValue(null);
  mocks.put.mockResolvedValue("created");
  mocks.runner.mockResolvedValue({ok:true,sourceVersion:3,bodyBase64:jpeg.toString("base64")});
});
describe("private homepage thumbnail cache",()=>{
  it("separates owners, projects and saved revisions",()=>{
    const a={userId:"owner_a",buildProjectId:project,sourceVersion:3};
    expect(thumbnailKey(a)).not.toBe(thumbnailKey({...a,userId:"owner_b"}));
    expect(thumbnailKey(a)).not.toBe(thumbnailKey({...a,sourceVersion:4}));
    expect(()=>thumbnailKey({...a,buildProjectId:"../escape"})).toThrow();
  });
  it("denies a foreign/archived project before accessing R2 or Runner",async()=>{
    mocks.find.mockResolvedValue(null);
    await expect(capture()).rejects.toMatchObject({status:404});
    expect(mocks.find).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({status:{not:"archived"},codeProject:{ownerId:"owner_a",archivedAt:null}})}));
    expect(mocks.read).not.toHaveBeenCalled();expect(mocks.runner).not.toHaveBeenCalled();
  });
  it("reuses a cached thumbnail and never starts a renderer for a cache hit",async()=>{
    mocks.read.mockResolvedValue(jpeg);
    await capture();expect(mocks.runner).not.toHaveBeenCalled();expect(mocks.put).not.toHaveBeenCalled();
  });
  it("rechecks the saved revision before writing the screenshot",async()=>{
    mocks.find.mockResolvedValueOnce({codeProject:{currentVersion:3}}).mockResolvedValueOnce({codeProject:{currentVersion:4}});
    await expect(capture()).rejects.toMatchObject({status:409});expect(mocks.put).not.toHaveBeenCalled();
  });
  it("stores a valid screenshot only for the exact revision",async()=>{
    await capture();expect(mocks.runner).toHaveBeenCalledWith(`/build/previews/${preview}/thumbnail`,expect.any(String),{buildProjectId:project,sourceVersion:3},expect.objectContaining({signal:expect.any(AbortSignal)}));
    expect(mocks.put).toHaveBeenCalledWith(expect.objectContaining({mimeType:"image/jpeg",bytes:jpeg}));
  });
  it("does not dispatch a cancelled capture",async()=>{
    const abort=new AbortController();abort.abort();
    await expect(captureProjectThumbnail(new Request(req,{signal:abort.signal}),project,preview,3)).rejects.toMatchObject({status:408});
    expect(mocks.runner).not.toHaveBeenCalled();expect(mocks.put).not.toHaveBeenCalled();
  });
  it("forwards cancellation and refuses a late renderer result",async()=>{
    const abort=new AbortController();
    mocks.runner.mockImplementationOnce(async(_path,_actor,_body,options)=>{
      abort.abort();expect(options.signal.aborted).toBe(true);
      return {ok:true,sourceVersion:3,bodyBase64:jpeg.toString("base64")};
    });
    await expect(captureProjectThumbnail(new Request(req,{signal:abort.signal}),project,preview,3)).rejects.toMatchObject({status:408});
    expect(mocks.put).not.toHaveBeenCalled();
    await capture();expect(mocks.put).toHaveBeenCalledTimes(1);
  });
  it("rejects a late renderer result after its transport deadline",async()=>{
    const signals:AbortController[]=[];
    const timeout=vi.spyOn(AbortSignal,"timeout").mockImplementation(()=>{
      const controller=new AbortController();signals.push(controller);return controller.signal;
    });
    try{
      mocks.runner.mockImplementationOnce(async()=>{
        signals[1]!.abort();return {ok:true,sourceVersion:3,bodyBase64:jpeg.toString("base64")};
      });
      await expect(capture()).rejects.toMatchObject({status:504});
      expect(mocks.put).not.toHaveBeenCalled();
    }finally{timeout.mockRestore();}
  });
  it("rechecks authorization before acknowledging a cached screenshot",async()=>{
    mocks.read.mockResolvedValue(jpeg);
    mocks.find.mockResolvedValueOnce({codeProject:{currentVersion:3}}).mockResolvedValueOnce(null);
    await expect(capture()).rejects.toMatchObject({status:404});expect(mocks.runner).not.toHaveBeenCalled();
  });
  it("dashboard reads never invoke Runner or return stale revisions",async()=>{
    mocks.read.mockResolvedValue(jpeg);
    mocks.find.mockResolvedValueOnce({codeProject:{currentVersion:3}}).mockResolvedValueOnce({codeProject:{currentVersion:4}});
    await expect(readProjectThumbnail(req,project,3)).rejects.toMatchObject({status:409});
    expect(mocks.runner).not.toHaveBeenCalled();
  });
});


describe("thumbnail lifecycle",()=>{
  it("returns the newest previous image only through an authorized current-revision display read",async()=>{
    mocks.read.mockResolvedValueOnce(null).mockResolvedValueOnce(jpeg);
    const display=await readProjectThumbnailDisplay(req,project,3);
    expect(display).toMatchObject({version:2,bytes:jpeg,capturing:false});
    expect(mocks.read.mock.calls.map(call=>call[0])).toEqual([3,2].map(sourceVersion=>thumbnailKey({userId:"owner_a",buildProjectId:project,sourceVersion})));
    expect(mocks.runner).not.toHaveBeenCalled();
  });
  it("skips a corrupt JPEG without masking store errors",async()=>{
    mocks.read.mockResolvedValueOnce(Buffer.from("not a jpeg")).mockResolvedValueOnce(jpeg);
    expect(await readProjectThumbnailDisplay(req,project,3)).toMatchObject({version:2,bytes:jpeg});
    mocks.read.mockRejectedValueOnce(new Error("store unavailable"));
    await expect(readProjectThumbnailDisplay(req,project,3)).rejects.toThrow("store unavailable");
  });
  it("bounds a missing-image search to four keys and refuses direct historical access",async()=>{
    mocks.find.mockResolvedValue({codeProject:{currentVersion:9}});
    expect(await readProjectThumbnailDisplay(req,project,9)).toMatchObject({bytes:null,version:null});
    expect(mocks.read).toHaveBeenCalledTimes(4);
    await expect(readProjectThumbnail(req,project,8)).rejects.toMatchObject({status:409});
    expect(mocks.read).toHaveBeenCalledTimes(4);
  });
  it("rechecks ownership and current revision even when serving an older JPEG",async()=>{
    mocks.read.mockResolvedValueOnce(null).mockResolvedValueOnce(jpeg);
    mocks.find.mockResolvedValueOnce({codeProject:{currentVersion:3}}).mockResolvedValueOnce(null);
    await expect(readProjectThumbnailDisplay(req,project,3)).rejects.toMatchObject({status:404});
  });
  it("refreshes a cached revision only with a new valid JPEG",async()=>{
    mocks.read.mockResolvedValue(jpeg);
    await captureProjectThumbnail(req,project,preview,3,true);
    expect(mocks.runner).toHaveBeenCalledTimes(1);
    expect(mocks.replace).toHaveBeenCalledWith(expect.objectContaining({key:thumbnailKey({userId:"owner_a",buildProjectId:project,sourceVersion:3}),bytes:jpeg,mimeType:"image/jpeg"}));
    expect(mocks.put).not.toHaveBeenCalled();
  });
  it("does not replace the previous JPEG on capture failure or stale revision",async()=>{
    mocks.read.mockResolvedValue(jpeg);
    mocks.runner.mockRejectedValueOnce(new Error("unavailable"));
    await expect(captureProjectThumbnail(req,project,preview,3,true)).rejects.toThrow();
    expect(mocks.replace).not.toHaveBeenCalled();
    mocks.find.mockResolvedValueOnce({codeProject:{currentVersion:3}}).mockResolvedValueOnce({codeProject:{currentVersion:4}});
    await expect(captureProjectThumbnail(req,project,preview,3,true)).rejects.toMatchObject({status:409});
    expect(mocks.replace).not.toHaveBeenCalled();
  });
});


describe("authorized thumbnail cache misses",()=>{
  it("rechecks the owner and saved revision before reporting an exact miss",async()=>{
    expect(await readProjectThumbnail(req,project,3)).toBeNull();
    expect(mocks.find).toHaveBeenCalledTimes(2);
    expect(mocks.runner).not.toHaveBeenCalled();
  });
  it("does not report an exact miss after access is revoked or the revision changes",async()=>{
    mocks.find.mockResolvedValueOnce({codeProject:{currentVersion:3}}).mockResolvedValueOnce(null);
    await expect(readProjectThumbnail(req,project,3)).rejects.toMatchObject({status:404});
    mocks.find.mockResolvedValueOnce({codeProject:{currentVersion:3}}).mockResolvedValueOnce({codeProject:{currentVersion:4}});
    await expect(readProjectThumbnail(req,project,3)).rejects.toMatchObject({status:409});
  });
  it("does not report a display miss after access is revoked",async()=>{
    mocks.find.mockResolvedValueOnce({codeProject:{currentVersion:3}}).mockResolvedValueOnce(null);
    await expect(readProjectThumbnailDisplay(req,project,3)).rejects.toMatchObject({status:404});
  });
});


it("logs the sanitized cache-read stage in production without leaking raw storage errors",async()=>{
  const log=vi.spyOn(console,"warn").mockImplementation(()=>{});
  vi.stubEnv("NODE_ENV","production");
  try{
    mocks.read.mockRejectedValueOnce(new Error("private fixture credential and storage URL"));
    await expect(capture()).rejects.toThrow();
    expect(mocks.runner).not.toHaveBeenCalled();
    const call=log.mock.calls.find(([tag])=>tag==="[ZOE-THUMBNAIL-DIAG]");
    expect(call).toBeDefined();
    expect(JSON.parse(String(call?.[1]))).toMatchObject({stage:"r2-read",code:"UNCLASSIFIED",status:null});
    expect(JSON.stringify(log.mock.calls)).not.toContain("private fixture credential");
  }finally{log.mockRestore();vi.unstubAllEnvs();}
});

it("shares one authorized immutable capture and write per revision",async()=>{
  await Promise.all([capture(),capture(),capture()]);
  expect(mocks.put).toHaveBeenCalledOnce();expect(mocks.runner).toHaveBeenCalledOnce();
});

it("delegates current and historical screenshot reads and exact writes without local fallback",async()=>{
  vi.stubEnv("ZOESTORAGE_INTERNAL_URL","http://zoestorage:8078");
  try{
    mocks.remoteRead.mockResolvedValueOnce(null).mockResolvedValueOnce(jpeg);
    expect(await readProjectThumbnailDisplay(req,project,3)).toMatchObject({version:2,bytes:jpeg});
    expect(mocks.remoteRead.mock.calls.map(([scope])=>scope)).toEqual([3,2].map(sourceVersion=>({ownerId:"owner_a",buildProjectId:project,currentVersion:3,sourceVersion})));
    mocks.remoteRead.mockResolvedValue(null);mocks.remoteWrite.mockResolvedValue("created");
    await capture();
    expect(mocks.remoteWrite).toHaveBeenCalledWith(expect.objectContaining({ownerId:"owner_a",buildProjectId:project,currentVersion:3,sourceVersion:3,operationId:"12345678-1234-4234-8234-123456789abc",replace:false,byteLength:jpeg.length}),jpeg,expect.any(AbortSignal));
    mocks.remoteWrite.mockRejectedValueOnce(Error("storage unavailable"));
    await expect(captureProjectThumbnail(req,project,preview,3,true)).rejects.toThrow("storage unavailable");
    expect(mocks.read).not.toHaveBeenCalled();expect(mocks.put).not.toHaveBeenCalled();expect(mocks.replace).not.toHaveBeenCalled();
  }finally{vi.unstubAllEnvs();}
});
