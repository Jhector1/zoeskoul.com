import {it,expect} from "vitest";
import {PrivateStreamingJsonValidator} from "./privateStreamingJson";
import {inspectLargeOriginalMultipart} from "./inspectOriginalMultipart";
import {R2_ORIGINAL_RANGE_BYTES} from "@zoeskoul/build-application";
const validate=(chunks:readonly string[])=>{const validator=new PrivateStreamingJsonValidator();for(const chunk of chunks)validator.write(chunk);validator.finish();};
const valid=["null","true","false","0","-0","1.5e-10","-1E+2","0.1","1e400","[]","{}","[true,false,null,{},[]]",'{"a":[1,{"b":"\\uD800\\n\\/\\\\\\\""}],"a":0}', '"😀\u2028\u2029"', ' \r\n\t {"":0} \t'];
const invalid=[""," ","nul","falsex","[1,]","[,1]","[1 2]","[}","[",'{"a":1,}', '{"a" 1}', '{"a":}', '{a:1}', '{"a":1', '"x', '"\\u12"','"\\q"','"\\u00xx"','"a\nb"','"\u0000"',"00","-01","-","1.","1e","1e+",".1","+1","NaN","Infinity","1 true","{}[]","\u00a0null"];
it("matches JSON.parse for valid and invalid syntax at every split boundary",()=>{
 for(const text of [...valid,...invalid]){
  let accepted=true;try{JSON.parse(text);}catch{accepted=false;}
  for(let i=0;i<=text.length;i++){
   if(accepted){validate([text.slice(0,i),text.slice(i)]);}
   else expect(()=>validate([text.slice(0,i),text.slice(i)])).toThrow("BUILD_PROJECT_FILE_INVALID");
  }
 }
});
it("accepts a long scalar without materializing its value and bounds nesting state",()=>{
 const validator=new PrivateStreamingJsonValidator();validator.write('"');const chunk="x".repeat(1024*1024);
 for(let i=0;i<24;i++)validator.write(chunk);validator.write('"');validator.finish();
 validate(["[".repeat(4096),"0","]".repeat(4096)]);
 expect(()=>validate(["[".repeat(4097),"0","]".repeat(4097)])).toThrow("BUILD_PROJECT_FILE_INVALID");
});
it("matches JSON.parse on deterministic mutated nested documents and character-at-a-time streaming",()=>{
 const base=JSON.stringify({a:[1,-2,3.2e-8,"hello",true,null,{b:"é",c:[]}],d:{e:false}});
 for(let i=0;i<base.length;i++)for(const replacement of ["",":",",","0","[","}","\\",'"'," "]){
  const text=base.slice(0,i)+replacement+base.slice(i+1);let parsed=true,streamed=true;
  try{JSON.parse(text);}catch{parsed=false;}
  try{validate(text.split(""));}catch{streamed=false;}
  expect(streamed).toBe(parsed);
 }
});
it("inspects a real 21 MiB JSON fixture across UTF-8 boundaries with bounded reads",async()=>{
 const size=21*1024**2+3,bytes=new Uint8Array(size);bytes.fill(65);bytes[0]=34;bytes[size-1]=34;
 bytes.set([0xe2,0x82,0xac],R2_ORIGINAL_RANGE_BYTES-1);
 const asset={kind:"file" as const,name:"large.json",mimeType:"application/json",byteLength:size};
 let reads=0;const read=async(start:number,end:number)=>{reads++;expect(end-start+1<=R2_ORIGINAL_RANGE_BYTES).toBe(true);return bytes.subarray(start,end+1);};
 expect(await inspectLargeOriginalMultipart(asset,read)).toEqual({width:null,height:null,durationMs:null});expect(reads).toBe(Math.ceil(size/R2_ORIGINAL_RANGE_BYTES));
 bytes[size-1]=65;await expect(inspectLargeOriginalMultipart(asset,read)).rejects.toThrow("BUILD_PROJECT_FILE_INVALID");
},30_000);
it("preserves a remote read failure instead of permanently rejecting valid text or JSON",async()=>{
 for(const [name,mimeType] of [["a.json","application/json"],["a.txt","text/plain"]]){
  const asset={kind:"file" as const,name,mimeType,byteLength:21*1024**2};
  await expect(inspectLargeOriginalMultipart(asset,async()=>{throw Error("REMOTE_TEMPORARILY_UNAVAILABLE");})).rejects.toThrow("REMOTE_TEMPORARILY_UNAVAILABLE");
  await expect(inspectLargeOriginalMultipart(asset,async()=>new Uint8Array(0))).rejects.toThrow("BUILD_MEDIA_MULTIPART_LENGTH_MISMATCH");
 }
});
