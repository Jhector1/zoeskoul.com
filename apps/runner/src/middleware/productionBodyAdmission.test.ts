import { describe, expect, it, vi } from "vitest";
import express, { type Request, type RequestHandler, type Response, type NextFunction } from "express";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { withProductionBodyAdmission } from "./productionBodyAdmission.js";
import { withZoeBuildBuildSlot, zoeBuildProductionBodiesActive } from "../services/build/zoeBuildBuildCapacity.js";

function exchange() {
  const req = {body: Buffer.from("source"), aborted:false} as unknown as Request;
  const res = {destroyed:false, status:vi.fn().mockReturnThis(), json:vi.fn().mockReturnThis(), setHeader:vi.fn()} as unknown as Response;
  const next = vi.fn();
  return {req,res,next};
}
const pass: RequestHandler = (_req,_res,next) => next();
const invoke = (handler: RequestHandler, x: ReturnType<typeof exchange>) => handler(x.req,x.res,x.next);

describe("production source body admission", () => {
  it("refuses a second body before either parser or executor runs", async () => {
    let resume!: NextFunction;
    const json = vi.fn<RequestHandler>((_req,_res,next) => { resume=next; });
    const raw = vi.fn(pass), execute = vi.fn<RequestHandler>(async () => {});
    const handler = withProductionBodyAdmission(json,raw,execute);
    const first = exchange(), second = exchange();
    const running = invoke(handler, first);
    try {
      expect(zoeBuildProductionBodiesActive()).toBe(1);
      await invoke(handler, second);
      expect(second.res.status).toHaveBeenCalledWith(429);
      expect(second.res.json).toHaveBeenCalledWith({ok:false,code:"ZOEBUILD_BUILD_CAPACITY_EXHAUSTED"});
      expect(json).toHaveBeenCalledTimes(1);
      expect(raw).not.toHaveBeenCalled();
      expect(execute).not.toHaveBeenCalled();
    } finally { resume(); await running; }
    expect(first.req.body).toBeUndefined();
    expect(zoeBuildProductionBodiesActive()).toBe(0);
  });
  it("holds the body permit until execution settles after disconnect", async () => {
    let entered!: () => void, finish!: () => void;
    const started=new Promise<void>(resolve => {entered=resolve;});
    const hold=new Promise<void>(resolve => {finish=resolve;});
    const handler=withProductionBodyAdmission(pass,pass,async()=>{entered();await hold;});
    const first=exchange(); const running=invoke(handler,first);
    await started;
    try {
      first.res.destroyed=true;
      const second=exchange(); await invoke(handler,second);
      expect(second.res.status).toHaveBeenCalledWith(429);
      expect(zoeBuildProductionBodiesActive()).toBe(1);
    } finally {finish();await running;}
    expect(zoeBuildProductionBodiesActive()).toBe(0);
  });
  it("releases after parser failure and skips dispatch after aborted upload", async () => {
    const error=Error("parser failure"), execute=vi.fn<RequestHandler>();
    const first=exchange();
    await invoke(withProductionBodyAdmission(pass,(_req,_res,next)=>next(error),execute),first);
    expect(first.next).toHaveBeenCalledWith(error);
    expect(zoeBuildProductionBodiesActive()).toBe(0);
    const second=exchange();
    await invoke(withProductionBodyAdmission((_req,_res,next)=>{second.req.aborted=true;next();},pass,execute),second);
    expect(execute).not.toHaveBeenCalled();
    expect(zoeBuildProductionBodiesActive()).toBe(0);
  });
  it("releases after a thrown execution and permits the next request", async () => {
    const error=Error("execution failed"), first=exchange(), second=exchange();
    await invoke(withProductionBodyAdmission(pass,pass,async()=>{throw error;}),first);
    expect(first.next).toHaveBeenCalledWith(error);
    const execute=vi.fn<RequestHandler>(async()=>{});
    await invoke(withProductionBodyAdmission(pass,pass,execute),second);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(zoeBuildProductionBodiesActive()).toBe(0);
  });
  it("preserves actual JSON and raw parsing and keeps progress available", async () => {
    const app=express(), json=express.json(), raw=express.raw({type:"application/octet-stream",inflate:false});
    let entered!: () => void, finish!: () => void;
    const started=new Promise<void>(resolve=>{entered=resolve;});
    const hold=new Promise<void>(resolve=>{finish=resolve;});
    app.post("/build/jobs/production-build",withProductionBodyAdmission(json,raw,async(req,res)=>{
      if(Buffer.isBuffer(req.body)){entered();await hold;res.json({raw:req.body.toString("hex")});}
      else res.json({value:req.body});
    }));
    app.use(json);
    app.post("/build/jobs/production-build/progress",(_req,res)=>{res.json({ok:true});});
    const server=createServer(app);
    await new Promise<void>(resolve=>{server.listen(0,"127.0.0.1",resolve);});
    const base=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const url=base+"/build/jobs/production-build";
    const first=fetch(url,{method:"POST",headers:{"content-type":"application/octet-stream"},body:new Uint8Array([1,2,3])});
    const postJson=(path:string,value:unknown)=>fetch(path,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(value)});
    try {
      await started;
      const blocked=await postJson(url,{value:2});
      expect(blocked.status).toBe(429);
      expect(await blocked.json()).toEqual({ok:false,code:"ZOEBUILD_BUILD_CAPACITY_EXHAUSTED"});
      expect(await (await postJson(url+"/progress",{})).json()).toEqual({ok:true});
      finish();
      expect(await (await first).json()).toEqual({raw:"010203"});
      expect(await (await postJson(url,{value:3})).json()).toEqual({value:{value:3}});
    } finally {
      finish();
      await first.catch(()=>undefined);
      server.closeAllConnections();
      await new Promise<void>(resolve=>{server.close(()=>resolve());});
    }
    expect(zoeBuildProductionBodiesActive()).toBe(0);
  });
  it("does not parse a new production source while execution capacity is occupied", async () => {
    const parser=vi.fn(pass), handler=withProductionBodyAdmission(parser,pass,pass);
    const x=exchange();
    await withZoeBuildBuildSlot(async()=>{await invoke(handler,x);});
    expect(x.res.status).toHaveBeenCalledWith(429);
    expect(parser).not.toHaveBeenCalled();
    expect(zoeBuildProductionBodiesActive()).toBe(0);
  });
});
