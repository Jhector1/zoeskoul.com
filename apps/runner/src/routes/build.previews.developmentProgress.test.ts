import {afterEach,describe,expect,it,vi} from "vitest";
import type {Request,Response,NextFunction} from "express";
import {readTanstackDevelopmentPreviewProgress} from "./build.previews.developmentProgress.js";
import {nativePreviewStartupProgress} from "../services/build/nativePreviewStartupProgress.js";
const scope={buildProjectId:"project-a",sourceVersion:1,requestId:"11111111-1111-4111-8111-111111111111"};
function call(body:unknown=scope,actor="u:"+"a".repeat(64)){
  const req={body,header:(name:string)=>name==="x-actor-key"?actor:undefined} as unknown as Request;
  let status=0,payload:unknown;
  const res={setHeader:()=>res,status:(v:number)=>{status=v;return res;},json:(v:unknown)=>{payload=v;return res;}} as unknown as Response;
  readTanstackDevelopmentPreviewProgress(req,res,vi.fn() as NextFunction);
  return {status,payload};
}
afterEach(()=>{vi.unstubAllEnvs();vi.restoreAllMocks();});
describe("native preview progress observation",()=>{
  it("returns an explicit absent observation, not a missing route",()=>{
    vi.stubEnv("RUNNER_EXECUTION_POOL","zoebuild");
    vi.spyOn(nativePreviewStartupProgress,"read").mockReturnValue(null);
    expect(call()).toEqual({status:200,payload:{ok:true,percent:null}});
  });
  it("reports only scoped progress and does not change invalid scope rejection",()=>{
    vi.stubEnv("RUNNER_EXECUTION_POOL","zoebuild");
    const read=vi.spyOn(nativePreviewStartupProgress,"read").mockReturnValue(35);
    expect(call()).toEqual({status:200,payload:{ok:true,percent:35}});
    expect(read).toHaveBeenCalledWith("u:"+"a".repeat(64),scope);
    expect(call({...scope,sourceVersion:0}).status).toBe(404);
  });
});
