import {describe,it,expect} from "vitest";
import {inspectPrivateMp4,inspectPrivateMp4Ranges} from "./privateMp4Inspector";
import {ingestPrivateBuildMediaVideo,readPrivateBuildMedia} from "@zoeskoul/build-application";
import {privateVideoByteRange} from "./privateMediaTransport";
// Real 5-second, 720p H.264 clip, locally encoded for regression testing.
const FIXTURE="AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAAOzbW9vdgAAAGxtdmhkAAAAAAAAAAAAAAAAAAAD6AAAE4gAAQAAAQAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgAAAt50cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAABAAAAAAAAE4gAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAABQAAAALQAAAAAAAkZWR0cwAAABxlbHN0AAAAAAAAAAEAABOIAABAAAABAAAAAAJWbWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAABAAAABQABVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRlb0hhbmRsZXIAAAACAW1pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAAcFzdGJsAAAAwXN0c2QAAAAAAAAAAQAAALFhdmMxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAABQAC0ABIAAAASAAAAAAAAAABFUxhdmM2MS4xOS4xMDEgbGlieDI2NAAAAAAAAAAAAAAAGP//AAAAN2F2Y0MBZAAf/+EAGmdkAB+s2UBQBbsBEAAAAwAQAAADAEDxgxlgAQAGaOvjyyLA/fj4AAAAABBwYXNwAAAAAQAAAAEAAAAUYnRydAAAAAAAAAfzAAAAAAAAABhzdHRzAAAAAAAAAAEAAAAKAAAgAAAAABRzdHNzAAAAAAAAAAEAAAABAAAAYGN0dHMAAAAAAAAACgAAAAEAAEAAAAAAAQAAoAAAAAABAABAAAAAAAEAAAAAAAAAAQAAIAAAAAABAACgAAAAAAEAAEAAAAAAAQAAAAAAAAABAAAgAAAAAAEAAEAAAAAAHHN0c2MAAAAAAAAAAQAAAAEAAAAKAAAAAQAAADxzdHN6AAAAAAAAAAAAAAAKAAADkAAAACkAAAAmAAAAJQAAACUAAAAvAAAAKAAAACUAAAAlAAAALgAAABRzdGNvAAAAAAAAAAEAAAPjAAAAYXVkdGEAAABZbWV0YQAAAAAAAAAhaGRscgAAAAAAAAAAbWRpcmFwcGwAAAAAAAAAAAAAAAAsaWxzdAAAACSpdG9vAAAAHGRhdGEAAAABAAAAAExhdmY2MS43LjEwMwAAAAhmcmVlAAAFAG1kYXQAAAKtBgX//6ncRem95tlIt5Ys2CDZI+7veDI2NCAtIGNvcmUgMTY0IHIzMTA4IDMxZTE5ZjkgLSBILjI2NC9NUEVHLTQgQVZDIGNvZGVjIC0gQ29weWxlZnQgMjAwMy0yMDIzIC0gaHR0cDovL3d3dy52aWRlb2xhbi5vcmcveDI2NC5odG1sIC0gb3B0aW9uczogY2FiYWM9MSByZWY9MyBkZWJsb2NrPTE6MDowIGFuYWx5c2U9MHgzOjB4MTEzIG1lPWhleCBzdWJtZT03IHBzeT0xIHBzeV9yZD0xLjAwOjAuMDAgbWl4ZWRfcmVmPTEgbWVfcmFuZ2U9MTYgY2hyb21hX21lPTEgdHJlbGxpcz0xIDh4OGRjdD0xIGNxbT0wIGRlYWR6b25lPTIxLDExIGZhc3RfcHNraXA9MSBjaHJvbWFfcXBfb2Zmc2V0PS0yIHRocmVhZHM9MSBsb29rYWhlYWRfdGhyZWFkcz0xIHNsaWNlZF90aHJlYWRzPTAgbnI9MCBkZWNpbWF0ZT0xIGludGVybGFjZWQ9MCBibHVyYXlfY29tcGF0PTAgY29uc3RyYWluZWRfaW50cmE9MCBiZnJhbWVzPTMgYl9weXJhbWlkPTIgYl9hZGFwdD0xIGJfYmlhcz0wIGRpcmVjdD0xIHdlaWdodGI9MSBvcGVuX2dvcD0wIHdlaWdodHA9MiBrZXlpbnQ9MjUwIGtleWludF9taW49MiBzY2VuZWN1dD00MCBpbnRyYV9yZWZyZXNoPTAgcmNfbG9va2FoZWFkPTQwIHJjPWNyZiBtYnRyZWU9MSBjcmY9MjMuMCBxY29tcD0wLjYwIHFwbWluPTAgcXBtYXg9NjkgcXBzdGVwPTQgaXBfcmF0aW89MS40MCBhcT0xOjEuMDAAgAAAANtliIQAFv/+7lT+BTdTHp01U0hkSe1146sLyU8bUVf6b1C4jGHHktwAAAMAAAMAAAMAAAMAHhM1bHMgxrZp4SAAAAMAAD6AACtAADjAAIYAAVcABHwAEVAAToABZAAI4AAvgAF4AAiAAEQAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAD9kAAAAlQZokbEFf/talUAAAAwAAAwAAAwAAAwAAAwAAAwAAAwAAAwBlwAAAACJBnkJ4gp8AAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAIuBAAAAIQGeYXRBLwAAAwAAAwAAAwAAAwAAAwAAAwAAAwAAAwABiwAAACEBnmNqQS8AAAMAAAMAAAMAAAMAAAMAAAMAAAMAAAMAAYsAAAArQZpoSahBaJlMCCn//taMsAAAAwAAAwAAAwAAAwAAAwAAAwAAAwAAAwDLgQAAACRBnoZFESwU/wAAAwAAAwAAAwAAAwAAAwAAAwAAAwAAAwAAi4EAAAAhAZ6ldEEvAAADAAADAAADAAADAAADAAADAAADAAADAAGLAAAAIQGep2pBLwAAAwAAAwAAAwAAAwAAAwAAAwAAAwAAAwABiwAAACpBmqlJqEFsmUwIJf/+tSqAAAADAAADAAADAAADAAADAAADAAADAAADAxo=";
const clip=()=>Buffer.from(FIXTURE,"base64");
// Insert an opaque C2PA box ahead of moov, as in the live Gemini output.
// Rebase the fixture's absolute chunk offset; no sample bytes are changed.
const c2paUuid=Buffer.from("d8fec3d61b0e483c92975828877ec481","hex");
function uuidBox(userType=c2paUuid,payload=Buffer.from("opaque manifest fixture")){
  const box=Buffer.alloc(8+userType.length+payload.length);
  box.writeUInt32BE(box.length,0);box.write("uuid",4);
  userType.copy(box,8);payload.copy(box,8+userType.length);
  return box;
}
function insertAfterFtyp(...boxes:Buffer[]){
  const b=clip(),offset=b.readUInt32BE(0),extra=Buffer.concat(boxes);
  const stco=b.indexOf("stco");
  b.writeUInt32BE(b.readUInt32BE(stco+12)+extra.length,stco+12);
  return Buffer.concat([b.subarray(0,offset),extra,b.subarray(offset)]);
}
describe("private MP4 structural admission",()=>{
  it("accepts a locally encoded 360p H.264 fixture",()=>{
    const bytes=Buffer.from("AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAAOzbW9vdgAAAGxtdmhkAAAAAAAAAAAAAAAAAAAD6AAAE4gAAQAAAQAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgAAAt50cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAABAAAAAAAAE4gAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAoAAAAFoAAAAAAAkZWR0cwAAABxlbHN0AAAAAAAAAAEAABOIAABAAAABAAAAAAJWbWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAABAAAABQABVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRlb0hhbmRsZXIAAAACAW1pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAAcFzdGJsAAAAwXN0c2QAAAAAAAAAAQAAALFhdmMxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAoABaABIAAAASAAAAAAAAAABFUxhdmM2MS4xOS4xMDEgbGlieDI2NAAAAAAAAAAAAAAAGP//AAAAN2F2Y0MBZAAW/+EAGmdkABas2UCgL/lwEQAAAwABAAADAAQPFi2WAQAGaOvjyyLA/fj4AAAAABBwYXNwAAAAAQAAAAEAAAAUYnRydAAAAAAAAAYbAAAAAAAAABhzdHRzAAAAAAAAAAEAAAAKAAAgAAAAABRzdHNzAAAAAAAAAAEAAAABAAAAYGN0dHMAAAAAAAAACgAAAAEAAEAAAAAAAQAAoAAAAAABAABAAAAAAAEAAAAAAAAAAQAAIAAAAAABAACgAAAAAAEAAEAAAAAAAQAAAAAAAAABAAAgAAAAAAEAAEAAAAAAHHN0c2MAAAAAAAAAAQAAAAEAAAAKAAAAAQAAADxzdHN6AAAAAAAAAAAAAAAKAAADEQAAABYAAAATAAAAEwAAABMAAAAbAAAAFQAAABMAAAATAAAAGwAAABRzdGNvAAAAAAAAAAEAAAPjAAAAYXVkdGEAAABZbWV0YQAAAAAAAAAhaGRscgAAAAAAAAAAbWRpcmFwcGwAAAAAAAAAAAAAAAAsaWxzdAAAACSpdG9vAAAAHGRhdGEAAAABAAAAAExhdmY2MS43LjEwMwAAAAhmcmVlAAAD2W1kYXQAAAKtBgX//6ncRem95tlIt5Ys2CDZI+7veDI2NCAtIGNvcmUgMTY0IHIzMTA4IDMxZTE5ZjkgLSBILjI2NC9NUEVHLTQgQVZDIGNvZGVjIC0gQ29weWxlZnQgMjAwMy0yMDIzIC0gaHR0cDovL3d3dy52aWRlb2xhbi5vcmcveDI2NC5odG1sIC0gb3B0aW9uczogY2FiYWM9MSByZWY9MyBkZWJsb2NrPTE6MDowIGFuYWx5c2U9MHgzOjB4MTEzIG1lPWhleCBzdWJtZT03IHBzeT0xIHBzeV9yZD0xLjAwOjAuMDAgbWl4ZWRfcmVmPTEgbWVfcmFuZ2U9MTYgY2hyb21hX21lPTEgdHJlbGxpcz0xIDh4OGRjdD0xIGNxbT0wIGRlYWR6b25lPTIxLDExIGZhc3RfcHNraXA9MSBjaHJvbWFfcXBfb2Zmc2V0PS0yIHRocmVhZHM9MSBsb29rYWhlYWRfdGhyZWFkcz0xIHNsaWNlZF90aHJlYWRzPTAgbnI9MCBkZWNpbWF0ZT0xIGludGVybGFjZWQ9MCBibHVyYXlfY29tcGF0PTAgY29uc3RyYWluZWRfaW50cmE9MCBiZnJhbWVzPTMgYl9weXJhbWlkPTIgYl9hZGFwdD0xIGJfYmlhcz0wIGRpcmVjdD0xIHdlaWdodGI9MSBvcGVuX2dvcD0wIHdlaWdodHA9MiBrZXlpbnQ9MjUwIGtleWludF9taW49MiBzY2VuZWN1dD00MCBpbnRyYV9yZWZyZXNoPTAgcmNfbG9va2FoZWFkPTQwIHJjPWNyZiBtYnRyZWU9MSBjcmY9MjMuMCBxY29tcD0wLjYwIHFwbWluPTAgcXBtYXg9NjkgcXBzdGVwPTQgaXBfcmF0aW89MS40MCBhcT0xOjEuMDAAgAAAAFxliIQAFv/+99M/zLLsmiS146j3op4mX0N1JQGblsTtOoAAAAMAAAMAAB68FghEPzIoq68AAAMAyoAXAHuD7CVCGiCiKikD+GUIUOkZQAAAAwAAAwAAAwAAAwDAgQAAABJBmiRsQV/+1qVQAAADAAADA8IAAAAPQZ5CeIKfAAADAAADAAVNAAAADwGeYXRBLwAAAwAAAwAOmAAAAA8BnmNqQS8AAAMAAAMADpkAAAAXQZpoSahBaJlMCCn//taMsAAAAwAAB4UAAAARQZ6GRREsFP8AAAMAAAMABU0AAAAPAZ6ldEEvAAADAAADAA6ZAAAADwGep2pBLwAAAwAAAwAOmAAAABdBmqlJqEFsmUwIJf/+tSqAAAADAAAdUA==","base64");
    expect(inspectPrivateMp4(bytes)).toMatchObject({width:640,height:360,durationMs:5000});
  });
  it("admits the C2PA provenance UUID before moov without changing video metadata",()=>{
    expect(inspectPrivateMp4(insertAfterFtyp(uuidBox()))).toEqual(inspectPrivateMp4(clip()));
  });
  it("rejects unknown top-level UUID user types",()=>{
    expect(()=>inspectPrivateMp4(insertAfterFtyp(uuidBox(Buffer.alloc(16))))).toThrow();
  });
  it("rejects truncated UUID user types and empty provenance payloads",()=>{
    expect(()=>inspectPrivateMp4(insertAfterFtyp(uuidBox(c2paUuid.subarray(0,15),Buffer.alloc(0))))).toThrow();
    expect(()=>inspectPrivateMp4(insertAfterFtyp(uuidBox(c2paUuid,Buffer.alloc(0))))).toThrow();
  });
  it("rejects duplicate provenance boxes",()=>{
    expect(()=>inspectPrivateMp4(insertAfterFtyp(uuidBox(),uuidBox()))).toThrow();
  });
  it("still rejects out-of-bounds boxes and external data references with provenance",()=>{
    const b=insertAfterFtyp(uuidBox());
    const ref=b.indexOf("url ");b.writeUInt32BE(0,ref+4);
    expect(()=>inspectPrivateMp4(b)).toThrow();
    const oversized=insertAfterFtyp(uuidBox());oversized.writeUInt32BE(0xffffffff,oversized.readUInt32BE(0));
    expect(()=>inspectPrivateMp4(oversized)).toThrow();
  });
  it("still rejects invalid chunk offsets with provenance",()=>{
    const b=insertAfterFtyp(uuidBox());b.writeUInt32BE(1,b.indexOf("stco")+12);
    expect(()=>inspectPrivateMp4(b)).toThrow();
  });
  it("reads actual 720p H.264 metadata",()=>expect(inspectPrivateMp4(clip())).toEqual({mimeType:"video/mp4",width:1280,height:720,durationMs:5000}));
  it("rejects a signature-only payload",()=>expect(()=>inspectPrivateMp4(clip().subarray(0,32))).toThrow());
  it("rejects truncated movie bytes",()=>expect(()=>inspectPrivateMp4(clip().subarray(0,-1))).toThrow());
  it("rejects oversized boxes",()=>{const b=clip();b.writeUInt32BE(0xffffffff,0);expect(()=>inspectPrivateMp4(b)).toThrow();});
  it("rejects external data references",()=>{const b=clip();const p=b.indexOf("url ");expect(p).toBeGreaterThan(0);b.writeUInt32BE(0,p+4);expect(()=>inspectPrivateMp4(b)).toThrow();});
  it("rejects unsupported video codecs",()=>{const b=clip();const p=b.indexOf("avc1",b.indexOf("stsd"));expect(p).toBeGreaterThan(0);b.write("hvc1",p);expect(()=>inspectPrivateMp4(b)).toThrow();});
  it("retains generated dimensions while allowing bounded uploaded dimensions",()=>{const b=clip();const p=b.indexOf("avc1",b.indexOf("stsd"));b.writeUInt16BE(1920,p+28);expect(()=>inspectPrivateMp4(b)).toThrow();expect(inspectPrivateMp4(b,"uploaded").width).toBe(1920);b.writeUInt16BE(1921,p+28);expect(()=>inspectPrivateMp4(b,"uploaded")).toThrow();});
  it("rejects chunk offsets outside media data",()=>{const b=clip();const p=b.indexOf("stco");expect(p).toBeGreaterThan(0);b.writeUInt32BE(1,p+12);expect(()=>inspectPrivateMp4(b)).toThrow();});
  it("rejects oversized media",()=>expect(()=>inspectPrivateMp4(new Uint8Array(20*1024*1024+1))).toThrow());
});
describe("private video byte ranges",()=>{
  it("supports ordinary, open-ended, suffix and clipped ranges",()=>{
    expect(privateVideoByteRange(null,100)).toBeNull();
    expect(privateVideoByteRange("bytes=10-19",100)).toEqual({start:10,end:19});
    expect(privateVideoByteRange("bytes=99-",100)).toEqual({start:99,end:99});
    expect(privateVideoByteRange("bytes=-20",100)).toEqual({start:80,end:99});
    expect(privateVideoByteRange("bytes=90-999",100)).toEqual({start:90,end:99});
    expect(privateVideoByteRange("bytes=-999",100)).toEqual({start:0,end:99});
  });
  it("rejects invalid, unsatisfiable and multi-range requests",()=>{
    for(const value of ["bytes=-0","bytes=100-","bytes=20-10","bytes=0-1,3-5","items=0-1","bytes=-","bytes=9999999999999999-","bytes=0-1\n"]){
      expect(()=>privateVideoByteRange(value,100)).toThrow();
    }
  });
});

it("retains a verified uploaded video with exact owner, immutable filename and no provider identity",async()=>{
  const bytes=clip(),actorUserId="owner_test",buildProjectId="project_test",assetId="asset_"+"a".repeat(32);
  let retained: Awaited<ReturnType<typeof ingestPrivateBuildMediaVideo>>|null=null;
  let object:Uint8Array|null=null;let puts=0;
  const catalog={find:async()=>retained,reserve:async()=>retained?"ready" as const:"pending" as const,commit:async(asset:Awaited<ReturnType<typeof ingestPrivateBuildMediaVideo>>)=>{retained=asset;return asset;}};
  const store={putIfAbsent:async(input:{bytes:Uint8Array})=>{object=input.bytes;puts++;return "created" as const;},read:async()=>object};
  const input={actorUserId,buildProjectId,assetId,ownership:{getActiveProjectOwnerId:async()=>actorUserId},bytes,catalog,store,origin:"uploaded" as const,providerId:null,modelId:null,originalFileName:"background.mp4",inspector:{inspect:async(b:Uint8Array)=>inspectPrivateMp4(b,"uploaded")}};
  const asset=await ingestPrivateBuildMediaVideo(input);
  expect(asset).toMatchObject({kind:"video",origin:"uploaded",originalFileName:"background.mp4",providerId:null,modelId:null,durationMs:5000});
  expect(await ingestPrivateBuildMediaVideo(input)).toEqual(asset);expect(puts).toBe(1);
  expect((await readPrivateBuildMedia(input))?.bytes).toEqual(Uint8Array.from(bytes));
  await expect(ingestPrivateBuildMediaVideo({...input,actorUserId:"foreign_owner"})).rejects.toThrow("BUILD_MEDIA_ACCESS_DENIED");
  expect(puts).toBe(1);
});

function clipWithDuration(ms:number){
  const b=clip(),mvhd=b.indexOf("mvhd"),mdhd=b.indexOf("mdhd");
  // Version-0 fixture, movie timescale 1000, media timescale 16384.
  b.writeUInt32BE(ms,mvhd+20);b.writeUInt32BE(Math.round(ms*16384/1000),mdhd+20);
  return b;
}
it("separates uploaded duration admission from generated clip limits",()=>{
  for(const durationMs of [500,12000,60000,900000]){
    const bytes=clipWithDuration(durationMs);
    expect(inspectPrivateMp4(bytes,"uploaded").durationMs).toBe(durationMs);
    expect(()=>inspectPrivateMp4(bytes,"generated")).toThrow();
  }
  expect(()=>inspectPrivateMp4(clipWithDuration(0),"uploaded")).toThrow();
});
it("commits and reads a long uploaded original while refusing the same bytes in the generated lane",async()=>{
  const bytes=clipWithDuration(900000),actorUserId="owner_test",buildProjectId="project_test",assetId="asset_"+"c".repeat(32);
  let retained:Awaited<ReturnType<typeof ingestPrivateBuildMediaVideo>>|null=null;
  let object:Uint8Array|null=null;let puts=0;
  const catalog={find:async()=>retained,reserve:async()=>retained?"ready" as const:"pending" as const,commit:async(asset:Awaited<ReturnType<typeof ingestPrivateBuildMediaVideo>>)=>{retained=asset;return asset;}};
  const store={putIfAbsent:async(input:{bytes:Uint8Array})=>{object=input.bytes;puts++;return "created" as const;},read:async()=>object};
  const common={actorUserId,buildProjectId,assetId,ownership:{getActiveProjectOwnerId:async()=>actorUserId},bytes,catalog,store,inspector:{inspect:async(b:Uint8Array)=>inspectPrivateMp4(b,"uploaded")}};
  const input={...common,origin:"uploaded" as const,providerId:null,modelId:null,originalFileName:"recording.mp4"};
  const asset=await ingestPrivateBuildMediaVideo(input);
  expect(asset.durationMs).toBe(900000);
  expect(await ingestPrivateBuildMediaVideo(input)).toEqual(asset);
  expect((await readPrivateBuildMedia(input))?.bytes).toEqual(Uint8Array.from(bytes));
  await expect(ingestPrivateBuildMediaVideo({...common,origin:"generated",providerId:"provider-test",modelId:"model"})).rejects.toThrow("BUILD_MEDIA_VIDEO_METADATA_INVALID");
  expect(puts).toBe(1);
});

// A sparse virtual >4 GiB MP4 with a 64-bit mdat length. No large allocation.
it("inspects a large sparse uploaded MP4 using only metadata ranges",async()=>{
 const bytes=clip(),mdat=bytes.indexOf("mdat")-4,mediaStart=mdat+8;
 const prefix=Buffer.from(bytes.subarray(0,mdat));
 // Existing 32-bit stco still points to first sample; only the mdat header grew.
 const stco=prefix.indexOf("stco");prefix.writeUInt32BE(prefix.readUInt32BE(stco+12)+8,stco+12);
 const header=Buffer.alloc(16);header.writeUInt32BE(1);header.write("mdat",4);header.writeBigUInt64BE(5n*1024n**3n,8);
 const small=Buffer.concat([prefix,header]);let readBytes=0;
 const out=await inspectPrivateMp4Ranges(mdat+5*1024**3,async(start,end)=>{readBytes+=end-start+1;if(end>=small.length)throw Error("sample data read");return small.subarray(start,end+1);});
 expect(out).toEqual(inspectPrivateMp4(bytes));expect(readBytes<small.length*2).toBe(true);
 expect(mediaStart<small.length).toBe(true);
});
it("range inspector preserves provenance and rejects external references",async()=>{
 const bytes=insertAfterFtyp(uuidBox());const read=async(start:number,end:number)=>bytes.subarray(start,end+1);
 expect(await inspectPrivateMp4Ranges(bytes.length,read)).toEqual(inspectPrivateMp4(bytes));
 bytes.writeUInt32BE(0,bytes.indexOf("url ")+4);
 await expect(inspectPrivateMp4Ranges(bytes.length,read)).rejects.toThrow("BUILD_MEDIA_VIDEO_STRUCTURE_INVALID");
});
