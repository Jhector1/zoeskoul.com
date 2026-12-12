import {describe,expect,it} from "vitest";
import {encodeDevelopmentMigrationFrame,decodeDevelopmentMigrationFrame,isDevelopmentMigrationTransportTicket,parseDevelopmentMigrationEnvelope,BUILD_EXECUTOR_HTTP_BODY_LIMIT_BYTES} from "./index";
const ticket="opaque."+"a".repeat(64);
const source=Uint8Array.from([0,0,0,1,255,0,128]);
describe("development migration private transport",()=>{
 it("preserves exact source bytes and ticket, including a nonzero frame offset",()=>{const b=new Uint8Array(encodeDevelopmentMigrationFrame(ticket,source)),outer=new Uint8Array(b.length+2);outer.set(b,1);const decoded=decodeDevelopmentMigrationFrame(outer.subarray(1,-1));expect(decoded.ticket).toBe(ticket);expect(decoded.source).toEqual(source);});
 it("rejects invalid ticket, truncated frame and oversize body",()=>{for(const t of ["", "opaque.abc", "opaque\n."+"a".repeat(64),"x".repeat(256*1024)+"."+"a".repeat(64)])expect(isDevelopmentMigrationTransportTicket(t)).toBe(false);expect(()=>encodeDevelopmentMigrationFrame(ticket,new Uint8Array(BUILD_EXECUTOR_HTTP_BODY_LIMIT_BYTES))).toThrow();const frame=new Uint8Array(encodeDevelopmentMigrationFrame(ticket,source));new DataView(frame.buffer).setUint32(0,frame.length);expect(()=>decodeDevelopmentMigrationFrame(frame)).toThrow();expect(()=>decodeDevelopmentMigrationFrame(frame.subarray(0,4))).toThrow();});
 it("rejects extra envelope fields or missing ticket before source parsing",()=>{for(const x of [null,{}, {ticket,request:{},password:"x"},{ticket:"bad",request:{}}])expect(()=>parseDevelopmentMigrationEnvelope(x)).toThrow();});
});
