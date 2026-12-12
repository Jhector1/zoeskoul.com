import {describe,expect,it} from "vitest";
import {createHash} from "node:crypto";
import type {ProductionBuildJobRequestV1,TanstackWorkerArtifactV1} from "@zoeskoul/build-executor-contracts";
import {shouldRunWorkerSmoke,workerSmokeCommand,selectWorkerSmokeAssets} from "./tanstackWorkerRuntimePolicy.js";
const req:ProductionBuildJobRequestV1={protocolVersion:1,operation:"production-build",buildProjectId:"cmwqiqnly0002eldlcafn1xjx",sourceVersion:7,stackId:"tanstack-start-v1",templateId:"tanstack-start-v1",files:[]};
const artifact:TanstackWorkerArtifactV1={type:"node-server-bundle",serverOutputPath:"dist/server",assetsOutputPath:"dist/client",entrypoint:"server.js",sha256:"a".repeat(64),totalBytes:3,files:[{path:"server/server.js",encoding:"base64",data:"YQ=="},{path:"client/assets/app.js",encoding:"base64",data:"Yg=="},{path:"client/assets/app.css",encoding:"base64",data:"Yw=="}]};
describe("canonical compiled Node runtime",()=>{
 it("preserves exact source opt-in",()=>{const flag=req.buildProjectId+":7:"+createHash("sha256").update(JSON.stringify({files:req.files,binaryFiles:[]})).digest("hex");expect(shouldRunWorkerSmoke(req,flag)).toBe(true);expect(shouldRunWorkerSmoke({...req,sourceVersion:8},flag)).toBe(false);expect(shouldRunWorkerSmoke(req,"")).toBe(false);});
 it("uses fixed loopback executable, never user argv",()=>{const command=workerSmokeCommand(artifact);expect(command.slice(0,3)).toEqual(["node","--input-type=module","-e"]);expect(command[3]).toContain("server.js");expect(command[3]).toContain("127.0.0.1");expect(command[3]).not.toContain("wrangler");});
 it("rejects legacy artifact, ambiguous entry and missing entry",()=>{expect(()=>workerSmokeCommand({...artifact,type:"worker-bundle"} as never)).toThrow();expect(()=>workerSmokeCommand({...artifact,files:[...artifact.files,{path:"server/wrangler.json",encoding:"base64",data:"e30="}]})).toThrow();expect(()=>workerSmokeCommand({...artifact,files:artifact.files.slice(1)})).toThrow();});
 it("selects exact referenced compiled client assets",()=>{expect(selectWorkerSmokeAssets(artifact,'<script src="/assets/app.js"></script><link href="/assets/app.css">').map(x=>x.path)).toEqual(["client/assets/app.js","client/assets/app.css"]);expect(()=>selectWorkerSmokeAssets(artifact,'<script src="https://example.com/assets/app.js"></script>')).toThrow();});
});
