/** Bounded ISO BMFF inspection for non-fragmented MP4.
 * No native decoder, network fetch, external data reference or filesystem I/O.
 * Structural admission, not proof that every compressed frame decodes. */
import {BuildMediaStorageError,PRIVATE_VIDEO_MAX_BYTES,isPrivateVideoDimensions,isPrivateVideoDuration} from "@zoeskoul/build-application";
type Box={type:string;start:number;end:number};
// C2PA manifest UUID used by ISO BMFF provenance metadata. Treat its
// payload as opaque; this does not verify the manifest or its signature.
const C2PA_UUID=[0xd8,0xfe,0xc3,0xd6,0x1b,0x0e,0x48,0x3c,0x92,0x97,0x58,0x28,0x87,0x7e,0xc4,0x81] as const;
const invalid=():never=>{throw new BuildMediaStorageError("BUILD_MEDIA_VIDEO_STRUCTURE_INVALID");};
export function inspectPrivateMp4(bytes:Uint8Array,origin:"generated"|"uploaded"="generated") {
  if(!(bytes instanceof Uint8Array)||bytes.length<32||bytes.length>PRIVATE_VIDEO_MAX_BYTES)return invalid();
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  let count=0;
  function u32(p:number,end:number){if(p<0||p+4>end)return invalid();return view.getUint32(p);}
  function u16(p:number,end:number){if(p<0||p+2>end)return invalid();return view.getUint16(p);}
  function text(p:number,end:number){if(p<0||p+4>end)return invalid();return String.fromCharCode(...bytes.subarray(p,p+4));}
  function boxes(start:number,end:number):Box[]{
    const out:Box[]=[];
    while(start<end){
      if(++count>4096||end-start<8)return invalid();
      const size=u32(start,end),type=text(start+4,end);
      // This buffered transport accepts finite 32-bit boxes only.
      if(size<8||size>end-start)return invalid();
      out.push({type,start:start+8,end:start+size});start+=size;
    }
    return out;
  }
  function one(list:Box[],type:string):Box {const found=list.filter(b=>b.type===type);if(found.length!==1)return invalid();return found[0]!;}
  const top=boxes(0,bytes.length);
  if(top[0]?.type!=="ftyp")return invalid();
  let provenance=false;
  for(const b of top){
    if(b.type==="uuid"){
      // Permit one bounded C2PA box with a non-empty opaque payload only.
      // Unknown user types, short UUID headers and duplicates fail closed.
      if(provenance||b.end-b.start<=C2PA_UUID.length||
        !C2PA_UUID.every((value,i)=>bytes[b.start+i]===value))return invalid();
      provenance=true;
    }else if(!["ftyp","free","skip","wide","mdat","moov"].includes(b.type))return invalid();
  }
  const ftyp=one(top,"ftyp");if(ftyp.end-ftyp.start<8||(ftyp.end-ftyp.start)%4!==0)return invalid();
  const data=one(top,"mdat");if(data.end<=data.start)return invalid();
  const moov=one(top,"moov");
  return inspectMovieMetadata(bytes.subarray(moov.start,moov.end),data,origin);
}
/** Shared metadata checks. Chunk offsets remain absolute original-file offsets. */
function inspectMovieMetadata(bytes:Uint8Array,data:{start:number;end:number},origin:"generated"|"uploaded") {
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  let count=0;
  function u32(p:number,end:number){if(p<0||p+4>end)return invalid();return view.getUint32(p);}
  function u16(p:number,end:number){if(p<0||p+2>end)return invalid();return view.getUint16(p);}
  function text(p:number,end:number){if(p<0||p+4>end)return invalid();return String.fromCharCode(...bytes.subarray(p,p+4));}
  function boxes(start:number,end:number):Box[]{
    const out:Box[]=[];
    while(start<end){
      if(++count>4096||end-start<8)return invalid();
      const size=u32(start,end),type=text(start+4,end);
      // This buffered transport accepts finite 32-bit boxes only.
      if(size<8||size>end-start)return invalid();
      out.push({type,start:start+8,end:start+size});start+=size;
    }
    return out;
  }
  const children=(b:Box)=>boxes(b.start,b.end);
  function one(list:Box[],type:string):Box {const found=list.filter(b=>b.type===type);if(found.length!==1)return invalid();return found[0]!;}
  function duration(b:Box){
    const v=bytes[b.start];if(v!==0&&v!==1)return invalid();
    const p=b.start+(v===0?12:20),scale=u32(p,b.end);
    if(!scale)return invalid();
    const ticks=v===0?u32(p+4,b.end):u32(p+4,b.end)*2**32+u32(p+8,b.end);
    const ms=Math.round(ticks/scale*1000);
    if(!Number.isSafeInteger(ticks)||!isPrivateVideoDuration(origin,ms))return invalid();return ms;
  }
  const movie=boxes(0,bytes.length);
  if(movie.some(b=>b.type==="mvex"))return invalid();
  const durationMs=duration(one(movie,"mvhd"));
  const tracks=movie.filter(b=>b.type==="trak");if(tracks.length<1||tracks.length>2)return invalid();
  let width=0,height=0,audio=false;
  for(const track of tracks){
    const tr=children(track),media=children(one(tr,"mdia"));
    const kind=text(one(media,"hdlr").start+8,one(media,"hdlr").end);
    const trackDuration=duration(one(media,"mdhd"));
    if(Math.abs(trackDuration-durationMs)>1000)return invalid();
    const minf=children(one(media,"minf"));
    const dref=one(children(one(minf,"dinf")),"dref");
    if(u32(dref.start,dref.end)!==0||u32(dref.start+4,dref.end)!==1)return invalid();
    const ref=one(boxes(dref.start+8,dref.end),"url ");
    if(ref.end-ref.start!==4||u32(ref.start,ref.end)!==1)return invalid();
    const stbl=children(one(minf,"stbl")),stsd=one(stbl,"stsd");
    if(u32(stsd.start,stsd.end)!==0||u32(stsd.start+4,stsd.end)!==1)return invalid();
    const entries=boxes(stsd.start+8,stsd.end);if(entries.length!==1)return invalid();
    const entry=entries[0]!;
    if(u16(entry.start+6,entry.end)!==1)return invalid();
    // Require non-empty sample timing, size, chunk and mapping tables.
    for(const type of ["stts","stsc"]){const b=one(stbl,type);if(!u32(b.start+4,b.end))return invalid();}
    const stsz=one(stbl,"stsz");if(!u32(stsz.start+8,stsz.end))return invalid();
    const offsets=stbl.filter(b=>b.type==="stco"||b.type==="co64");if(offsets.length!==1)return invalid();
    const o=offsets[0]!,n=u32(o.start+4,o.end),stride=o.type==="stco"?4:8;
    if(!n||n>100000||o.end-o.start!==8+n*stride)return invalid();
    for(let i=0;i<n;i++){const p=o.start+8+i*stride;const offset=stride===4?u32(p,o.end):u32(p,o.end)*2**32+u32(p+4,o.end);if(offset<data.start||offset>=data.end)return invalid();}
    if(kind==="vide"){
      if(width||!(entry.type==="avc1"||entry.type==="avc3"))return invalid();
      width=u16(entry.start+24,entry.end);height=u16(entry.start+26,entry.end);
      if(!isPrivateVideoDimensions(origin,width,height))return invalid();
      one(boxes(entry.start+78,entry.end),"avcC");
    }else if(kind==="soun"){
      if(audio||entry.type!=="mp4a")return invalid();audio=true;
    }else return invalid();
  }
  if(!width||!height)return invalid();
  return {mimeType:"video/mp4" as const,width,height,durationMs};
}
/** Inspect uploaded non-fragmented MP4 without downloading mdat. Only top-level
 * headers, the provenance UUID and bounded moov metadata are read. 64-bit top
 * level box sizes and co64 offsets are supported; unknown/external references
 * remain rejected. Call only on an immutable SHA-256-verified original. */
export async function inspectPrivateMp4Ranges(size:number,read:(start:number,end:number)=>Promise<Uint8Array>){
  if(!Number.isSafeInteger(size)||size<32)return invalid();
  const maxMetadata=16*1024*1024;
  async function exact(start:number,end:number){
    if(start<0||end<start||end>=size||end-start+1>maxMetadata)return invalid();
    const bytes=await read(start,end);if(bytes.byteLength!==end-start+1)return invalid();return bytes;
  }
  let position=0,count=0,provenance=false,ftyp=false;
  let data:{start:number;end:number}|undefined,movie:{start:number;end:number}|undefined;
  while(position<size){
    if(++count>4096||size-position<8)return invalid();
    const header=await exact(position,position+7),view=new DataView(header.buffer,header.byteOffset,header.byteLength);
    let length=view.getUint32(0),headerBytes=8;
    const type=String.fromCharCode(...header.subarray(4));
    if(position===0&&type!=="ftyp")return invalid();
    if(length===1){
      if(size-position<16)return invalid();const extended=await exact(position+8,position+15);
      const big=new DataView(extended.buffer,extended.byteOffset,8).getBigUint64(0);
      if(big>BigInt(Number.MAX_SAFE_INTEGER))return invalid();length=Number(big);headerBytes=16;
    }
    if(length<headerBytes||length>size-position)return invalid();
    const start=position+headerBytes,end=position+length;
    if(type==="ftyp"){
      if(ftyp||end-start<8||(end-start)%4!==0)return invalid();ftyp=true;
    }else if(type==="mdat"){
      if(data||start===end)return invalid();data={start,end};
    }else if(type==="moov"){
      if(movie||start===end||end-start>maxMetadata)return invalid();movie={start,end};
    }else if(type==="uuid"){
      if(provenance||end-start<=C2PA_UUID.length)return invalid();
      const uuid=await exact(start,start+C2PA_UUID.length-1);
      if(!C2PA_UUID.every((v,i)=>uuid[i]===v))return invalid();provenance=true;
    }else if(!["free","skip","wide"].includes(type))return invalid();
    position=end;
  }
  if(!ftyp||!data||!movie)return invalid();
  return inspectMovieMetadata(await exact(movie.start,movie.end-1),data,"uploaded");
}

export const privateMp4Inspector={async inspect(bytes:Uint8Array){return inspectPrivateMp4(bytes);}};
