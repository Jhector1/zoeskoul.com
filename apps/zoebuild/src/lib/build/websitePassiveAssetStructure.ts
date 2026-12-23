import {isWebsitePassiveAssetMime,hasPdfHeader,ZOEBUILD_PROJECT_LIMITS} from "@zoeskoul/build-executor-contracts";

export class WebsitePassiveAssetError extends Error {
  constructor(){super("WEBSITE_PASSIVE_ASSET_INVALID");}
}

/** Structural admission for opaque browser assets. Never decompress fonts or
 * render icons on the platform server. Full GIF decode is separately bounded.
 * The browser remains responsible for font and icon sanitization. */
export function assertWebsitePassiveAssetStructure(bytes:Uint8Array,mimeType:string):void {
  const fail=():never=>{throw new WebsitePassiveAssetError();};
  const n=bytes.length,max=ZOEBUILD_PROJECT_LIMITS.maxBinaryFileBytes;
  if(!isWebsitePassiveAssetMime(mimeType)||n<6||n>max)fail();
  if(mimeType==="application/pdf"){if(!hasPdfHeader(bytes))fail();return;}
  const d=new DataView(bytes.buffer,bytes.byteOffset,n);
  const tag=(offset:number)=>String.fromCharCode(...bytes.subarray(offset,offset+4));
  const range=(offset:number,length:number,minimum:number)=>offset>=minimum&&length>0&&offset<=n&&length<=n-offset;
  const optional=(offset:number,length:number,minimum:number)=>offset===0?length===0:range(offset,length,minimum);
  const sfnt=(v:number)=>v===0x00010000||v===0x4f54544f||v===0x74727565;
  if(mimeType==="font/woff"||mimeType==="font/woff2"){
    const v2=mimeType==="font/woff2",header=v2?48:44;
    if(n<header||tag(0)!==(v2?"wOF2":"wOFF")||!sfnt(d.getUint32(4))||d.getUint32(8)!==n||d.getUint16(14)!==0)fail();
    const count=d.getUint16(12),expanded=d.getUint32(16);
    if(!count||expanded<12+16*count||expanded>max)fail();
    const metaOffset=d.getUint32(v2?28:24),metaLength=d.getUint32(v2?32:28),metaOriginal=d.getUint32(v2?36:32);
    const privOffset=d.getUint32(v2?40:36),privLength=d.getUint32(v2?44:40);
    if(!optional(metaOffset,metaLength,header)||!optional(privOffset,privLength,header)||
      (metaOffset===0?metaOriginal!==0:!metaOriginal||metaOriginal>max))fail();
    if(v2){
      const compressed=d.getUint32(20);
      if(!compressed||compressed>=n-header||count>n-header-compressed)fail();
      // WOFF2 has a variable-length table directory followed by one compressed
      // block. Validate lengths without allocating/decompressing that block.
      let pos=header,total=12+16*count,transformed=0;
      const base128=()=>{
        let value=0;
        for(let i=0;i<5;i++){
          if(pos>=n)fail();
          const next=bytes[pos++]!;
          if((i===0&&next===0x80)||value>0x01ffffff)fail();
          value=value*128+(next&127);
          if(!(next&128))return value;
        }
        return fail();
      };
      for(let i=0;i<count;i++){
        if(pos>=n)fail();
        const flags=bytes[pos++]!,idx=flags&63,version=flags>>6;
        if(idx===63){if(pos+4>n)fail();pos+=4;}
        const original=base128();
        total+=Math.ceil(original/4)*4;
        const glyfOrLoca=idx===10||idx===11;
        const changed=glyfOrLoca?version!==3:version!==0;
        if(glyfOrLoca&&version!==0&&version!==3)fail();
        const length=changed?base128():original;
        if(idx===11&&changed&&length!==0)fail();
        transformed+=length;
        if(total>max||transformed>max)fail();
      }
      if(total!==expanded||!range(pos,compressed,header)||
        (metaOffset!==0&&metaOffset<pos+compressed)||(privOffset!==0&&privOffset<pos+compressed))fail();
    }else{
      const end=header+20*count;
      if(end>n)fail();
      let expandedTables=12+16*count;
      for(let i=0;i<count;i++){
        const p=header+20*i,offset=d.getUint32(p+4),length=d.getUint32(p+8),original=d.getUint32(p+12);
        if(!range(offset,length,end)||length>original||!original||original>max)fail();
        expandedTables+=Math.ceil(original/4)*4;
      }
      if(expandedTables!==expanded)fail();
    }
  }else if(mimeType==="font/ttf"||mimeType==="font/otf"){
    if(n<12||!(mimeType==="font/otf"?tag(0)==="OTTO":d.getUint32(0)===0x00010000||tag(0)==="true"))fail();
    const count=d.getUint16(4),end=12+16*count;
    if(!count||end>n)fail();
    const seen=new Set<string>();
    for(let i=0;i<count;i++){
      const p=12+16*i,key=tag(p),offset=d.getUint32(p+8),length=d.getUint32(p+12);
      if(seen.has(key)||offset<end||offset>n||length>n-offset)fail();
      seen.add(key);
    }
    if(!seen.has("head")||!seen.has("maxp")||!seen.has("cmap"))fail();
  }else if(mimeType==="image/x-icon"){
    const count=d.getUint16(4,true),end=6+16*count;
    if(d.getUint16(0,true)!==0||d.getUint16(2,true)!==1||!count||end>n)fail();
    for(let i=0;i<count;i++){
      const p=6+16*i,length=d.getUint32(p+8,true),offset=d.getUint32(p+12,true);
      if(!range(offset,length,end)||length<8)fail();
      const png=[137,80,78,71,13,10,26,10].every((v,j)=>bytes[offset+j]===v);
      const dib=d.getUint32(offset,true);
      if(!png&&(![12,40,52,56,108,124].includes(dib)||dib>length))fail();
    }
  }else if(mimeType==="image/gif"){
    if(n<14||!['GIF87a','GIF89a'].includes(String.fromCharCode(...bytes.subarray(0,6)))||!d.getUint16(6,true)||!d.getUint16(8,true)||bytes[n-1]!==0x3b)fail();
  }else fail();
}
