import {describe,expect,it,vi} from "vitest";
import type {NextFunction,Request,Response} from "express";
import {makeNativeDevelopmentFetchRoute} from "./build.previews.developmentNativeFetch.js";
import {TanstackPreviewTransportError} from "../services/build/tanstackPreviewDockerTransport.js";
import {DevelopmentPreviewRevisionTransitionError} from "../services/build/sharedPreviewRegistry.js";

const actorKey=`u:${"a".repeat(64)}`;
const previewId="preview_12345678-1234-4123-8123-123456789abc";
const body={buildProjectId:"stockroom",sourceVersion:4,request:{operation:"native-application-http"}};

function setup(failure?:unknown,requestBody:unknown=body){
  const fetch=vi.fn(async()=>{
    if(failure)throw failure;
    return {sourceVersion:4,response:{status:200,headers:{},bodyBase64:"",setCookies:[]}};
  });
  const handler=makeNativeDevelopmentFetchRoute({enabled:()=>true,actorKey:()=>actorKey,fetch:fetch as never});
  return async()=>{
    const req={params:{previewId},body:requestBody,header:vi.fn(()=>"11111111-1111-4111-8111-111111111111")} as unknown as Request;
    let status=200,payload:unknown;
    const headers=new Map<string,string>();
    const res={status:(value:number)=>{status=value;return res;},
      setHeader:(name:string,value:string)=>{headers.set(name,value);return res;},
      json:(value:unknown)=>{payload=value;return res;}} as unknown as Response;
    await handler(req,res,vi.fn() as NextFunction);
    return {status,payload,headers,fetch};
  };
}

describe("native development application transport boundary",()=>{
  it.each([
    ["queue_capacity",503],
    ["deadline",504],
    ["worker_protocol",502],
  ] as const)("maps %s to a bounded service status",async(stage,status)=>{
    const result=await setup(new TanstackPreviewTransportError(stage))();
    expect(result).toMatchObject({status,payload:{ok:false,code:"PREVIEW_TRANSPORT_UNAVAILABLE"}});
    expect(result.headers.get("Retry-After")).toBe(stage==="queue_capacity"?"1":undefined);
  });

  it("accepts the optional authenticated deadline without changing legacy request grammar",async()=>{
    const deadlineAtMs=Date.now()+10_000;
    const current=await setup(undefined,{...body,deadlineAtMs})();
    expect(current.status).toBe(200);
    expect(current.fetch).toHaveBeenCalledWith(expect.objectContaining({deadlineAtMs}));
    const legacy=await setup()();
    expect(legacy.status).toBe(200);
    for(const bad of [0,-1,1.5,"1000",null]){
      const invalid=await setup(undefined,{...body,deadlineAtMs:bad})();
      expect(invalid.status).toBe(410);
      expect(invalid.fetch).not.toHaveBeenCalled();
    }
  });
  it("classifies an authorized update as temporary without authorizing a read",async()=>{
    const result=await setup(new DevelopmentPreviewRevisionTransitionError("updating"))();
    expect(result).toMatchObject({status:503,payload:{ok:false,code:"PREVIEW_TRANSPORT_UNAVAILABLE"}});
    expect(result.headers.get("Retry-After")).toBe("1");
    expect(await setup(new DevelopmentPreviewRevisionTransitionError("stale"))()).toMatchObject({status:410,payload:{ok:false,code:"PREVIEW_ROUTE_STALE"}});
  });
  it("keeps authorization and identity failures indistinguishable while classifying stale routing",async()=>{
    expect(await setup(Error("private authority detail"))()).toMatchObject({
      status:410,payload:{ok:false,code:"PREVIEW_ROUTE_STALE"},
    });
  });
});
