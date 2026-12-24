import {afterEach,expect,it,vi} from "vitest";
import type {PrismaClient} from "@zoeskoul/db";
import {startFlyPreviewOriginSupervisor} from "./reactPreviewFlyProvision";
vi.mock("server-only",()=>({}));
vi.mock("@zoeskoul/platform-server/security/buildSecretStore",()=>({createBuildSecretStore:vi.fn()}));
vi.mock("./deleteOwnedBuildProject",()=>({BuildProjectDeleteBlockedError:Error}));
afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals();});
it("never resumes provisioning under a stale Fly provider configuration",async()=>{
 const env={ZOEBUILD_PREVIEW_ORIGIN_PROVIDER:"fly",ZOEBUILD_FLY_WRITE_TOKEN:"FlyV1 fixture",ZOEBUILD_FLY_MAX_GATEWAYS:"1",ZOEBUILD_FLY_ORGANIZATION_ID:"123",ZOEBUILD_FLY_ORGANIZATION:"fixture",ZOEBUILD_FLY_GATEWAY_IMAGE:"registry.fly.io/fixture@sha256:"+"a".repeat(64),ZOEBUILD_FLY_REGION:"ord",ZOEBUILD_FLY_RECEIVER_ORIGIN:"https://receiver.example.net"};
 for(const [key,value] of Object.entries(env))vi.stubEnv(key,value);
 const provider=vi.fn();vi.stubGlobal("fetch",provider);
 const findMany=vi.fn(async()=>[]),updateMany=vi.fn();
 const worker=startFlyPreviewOriginSupervisor({buildResource:{findMany,updateMany}} as unknown as PrismaClient);
 try{expect(findMany).toHaveBeenCalledWith({where:{type:"preview_origin",provider:"zoebuild-fly-preview-v1",status:"deleting"},orderBy:{updatedAt:"asc"}});}
 finally{await worker.stop();}
 expect(updateMany).not.toHaveBeenCalled();expect(provider).not.toHaveBeenCalled();
});
