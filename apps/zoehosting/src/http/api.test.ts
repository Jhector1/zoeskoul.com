import {it,expect,afterEach,vi} from "vitest";
import {randomBytes} from "node:crypto";
import {once} from "node:events";
import type {AddressInfo} from "node:net";
import {api} from "./api";
import {endpoint,signed,sign,hosting,secret} from "@zoeskoul/hosting-client/client";

const key=randomBytes(32).toString("hex");
const scope={ownerId:"owner-id",projectId:"project-id"};
const nonces=new Set<string>();
const execute=vi.fn(async()=>Response.json({ok:true}));
const running=api(key,{execute,ready:async()=>true,claim:async n=>{
 if(nonces.has(n))return false;
 nonces.add(n);return true;
}});
async function listen(){
 running.server.listen(0,"127.0.0.1");await once(running.server,"listening");
 const url="http://127.0.0.1:"+(running.server.address() as AddressInfo).port;
 vi.stubEnv("ZOEHOSTING_INTERNAL_URL",url);
 vi.stubEnv("ZOEHOSTING_BUILD_SECRET",key);
 return url;
}
afterEach(()=>{running.server.close();vi.unstubAllEnvs();vi.clearAllMocks()});
it("isolates liveness and readiness from command work",async()=>{
 const url=await listen();
 for(const path of ["/ready","/live"])expect((await fetch(url+path)).status).toBe(204);
 expect(execute).not.toHaveBeenCalled();
});
it("rejects stale proofs, cross-operation substitution, extra scope and nonce replay",async()=>{
 const url=await listen();
 const packet=signed(scope,{op:"domains"},key);
 const post=(input:typeof packet)=>fetch(url+endpoint,{...input,method:"POST"}).then(r=>r.status);
 expect(await post({...packet,body:packet.body.replace("domains","history")})).toBe(403);
 const h=packet.headers,time=String(Date.now()-60000);
 expect(await post({...packet,headers:{...h,"x-hosting-time":time,
   "x-hosting-proof":sign(key,packet.body,time,h["x-hosting-id"])}})).toBe(403);
 expect(await post(signed({...scope,admin:true} as typeof scope,{op:"history"},key))).toBe(400);
 expect(await post(signed(scope,{op:"manage",headers:{host:"evil.example"}},key))).toBe(400);
 expect(await post(packet)).toBe(200);
 expect(await post(packet)).toBe(409);
 expect(execute).toHaveBeenCalledTimes(1);
});
it("accepts only the private service origin and independent keys",async()=>{
 await listen();
 const signal=new AbortController().signal;
 expect((await hosting(scope,{op:"history"},signal)).status).toBe(200);
 vi.stubEnv("ZOEHOSTING_INTERNAL_URL","https://unknown.example");
 await expect(hosting(scope,{op:"history"},signal)).rejects.toThrow("HOSTING_ORIGIN");
 vi.stubEnv("ZOESTORAGE_BUILD_SECRET",key);
 expect(()=>secret()).toThrow("HOSTING_CONFIGURATION");
});
it("cancels before submission",async()=>{
 await listen();
 await expect(hosting(scope,{op:"history"},AbortSignal.abort())).rejects.toThrow();
 expect(execute).not.toHaveBeenCalled();
});
