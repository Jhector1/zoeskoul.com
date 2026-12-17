import {describe,it,expect} from "vitest";
import JSZip from "jszip";
import {archiveEntryName,createProjectArchive,validateArchiveEntries,parseArchiveSelection,type ArchiveEntry} from "./projectFileArchive";
const assetId="asset_1234567890";
const entries:ArchiveEntry[]=[{path:"Docs",assetId:null,byteLength:0},{path:"Docs/Empty",assetId:null,byteLength:0},{path:"Docs/one.csv",assetId,byteLength:3},{path:"two.csv",assetId:"asset_abcdefghij",byteLength:2}];
describe("verified original ZIP transport",()=>{
 it("preserves nested and empty folders, uses one lazy reader, and writes original bytes",async()=>{
  let active=0,max=0,reads=0;
  const stream=createProjectArchive(entries,async function*(entry){active++;max=Math.max(active,max);reads++;try{yield new Uint8Array(entry.byteLength).fill(entry.byteLength);}finally{active--;}});
  const zip=await JSZip.loadAsync(await new Response(stream).arrayBuffer());
  expect(Object.keys(zip.files)).toEqual(["Docs/","Docs/Empty/","Docs/one.csv","two.csv"]);
  expect(Array.from(await zip.file("Docs/one.csv")!.async("uint8array"))).toEqual([3,3,3]);
  expect(Array.from(await zip.file("two.csv")!.async("uint8array"))).toEqual([2,2]);
  expect(max).toBe(1);expect(reads).toBe(2);
 });
 it("rejects unsafe names, duplicate selections and archives beyond ZIP32 bounds",()=>{
  expect(()=>archiveEntryName("../bad",new Set(),true)).toThrow();
  const names=new Set<string>();expect(archiveEntryName("Report.csv",names,true)).toBe("Report.csv");expect(archiveEntryName("report.csv",names,true)).toBe("report (2).csv");
  expect(parseArchiveSelection({folderIds:[],assetIds:[assetId,assetId]})).toBeNull();
  expect(()=>validateArchiveEntries([{path:"a.csv",assetId,byteLength:4_000_000_001}])).toThrow();
 });
 it("does not complete a ZIP after original integrity failure",async()=>{
  const stream=createProjectArchive(entries,async function*(){yield new Uint8Array(1);});
  await expect(new Response(stream).arrayBuffer()).rejects.toThrow();
 });
 it("aborts a download when its request is canceled",async()=>{
  const controller=new AbortController();const stream=createProjectArchive(entries,async function*(entry,signal){controller.abort();signal.throwIfAborted();yield new Uint8Array(entry.byteLength);},controller.signal);
  await expect(new Response(stream).arrayBuffer()).rejects.toThrow();
 });
});
