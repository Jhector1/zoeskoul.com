/** Explicit local pilot only: import already-transformed bytes, never calls a provider. */
import {describe,it,expect} from "vitest";
import {createHash} from "node:crypto";
import {mkdtempSync,readFileSync,writeFileSync,rmSync,statSync} from "node:fs";
import {homedir,tmpdir} from "node:os";
import {join} from "node:path";
import {spawnSync} from "node:child_process";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {commitPrivateBuildMediaVariant,readPrivateBuildMediaVariant,readPrivateBuildMedia,resolveBuildAccess,type BuildMediaVariantInspector} from "@zoeskoul/build-application";
import {createPrismaBuildMediaCatalog} from "./prismaBuildMediaCatalog";
import {createPrismaBuildMediaVariantCatalog} from "./prismaBuildMediaVariantCatalog";
import {createZoeBuildPrivateR2ObjectStore,createZoeBuildPrivateR2VariantStore} from "./cloudflareR2MediaServer";
import {loadBuildAccessSnapshot} from "./buildAccessSnapshot";
const ownerId="cmt3w1ug9000eohdlocehhcs3",projectId="cmwvhkw410005u0dl1vc91xye",assetId="asset_f72113f4f990400db8549b64edf5470f";
const sourceSha="a0bfb6a841af004be136446b2659a1f27641258e90fbb962205b664a7ece61bd";
const root=join(homedir(),"Downloads","zoe-cloudflare-pilot-oj1a9buz");
const profiles=[
  ["video-mobile-v1","mobile.mp4","video/mp4","d63c1ad8a97bb97c6ea7e98e260e7f0e16bd4ce6acd72f3600da9375f991dd59",1377301,852,480,true],
  ["video-desktop-v1","desktop.mp4","video/mp4","5c68c1a496a5866a66ef9fe33997c3e7d9dffac9e9ac01b70aec914d29e84d88",2592859,1280,720,true],
  ["video-background-mobile-v1","background-mobile.mp4","video/mp4","898dd0c42545c8f372a587030be98241a6a9faecf88f218f6fa17dd9a0990f5a",1333153,852,480,false],
  ["video-poster-v1","poster.jpg","image/jpeg","81e59551cb9d92e00515e9252ddaff14659aa26dee8ce3ea6197afe0f018ab63",165094,852,480,false],
] as const;
const sha=(b:Uint8Array)=>createHash("sha256").update(b).digest("hex");
function tool(name:string,args:string[]){const r=spawnSync(name,args,{encoding:"utf8",timeout:45000,maxBuffer:1024*1024});if(r.status!==0||r.error||r.signal)throw Error("MEDIA_VARIANT_PILOT_DECODER_FAILED:"+name);return r.stdout;}
const inspector:BuildMediaVariantInspector={async inspect(bytes,expectedMimeType){
  const dir=mkdtempSync(join(tmpdir(),"zoe-variant-inspect-"));
  try{
    const path=join(dir,expectedMimeType==="video/mp4"?"input.mp4":"input.jpg");writeFileSync(path,bytes,{mode:0o600});
    const info=JSON.parse(tool("ffprobe",["-v","error","-protocol_whitelist","file,pipe","-show_entries","format=format_name,duration:stream=codec_type,codec_name,width,height,duration","-of","json",path])) as {format:{format_name:string;duration?:string};streams:{codec_type:string;codec_name:string;width?:number;height?:number;duration?:string}[]};
    const video=info.streams.filter(s=>s.codec_type==="video"),audio=info.streams.filter(s=>s.codec_type==="audio");
    if(video.length!==1||audio.length>1||info.streams.length!==video.length+audio.length)throw Error("MEDIA_VARIANT_PILOT_STREAMS_INVALID");
    const v=video[0]!;const isVideo=expectedMimeType==="video/mp4";
    if(!v.width||!v.height||(isVideo?(!info.format.format_name.split(",").includes("mp4")||v.codec_name!=="h264"):v.codec_name!=="mjpeg"||audio.length!==0))throw Error("MEDIA_VARIANT_PILOT_FORMAT_INVALID");
    const durationMs=isVideo?Math.round(Number(v.duration??info.format.duration)*1000):null;
    if(isVideo&&(!Number.isSafeInteger(durationMs)||durationMs!<1))throw Error("MEDIA_VARIANT_PILOT_DURATION_INVALID");
    tool("ffmpeg",["-nostdin","-v","error","-xerror","-threads","2","-protocol_whitelist","file,pipe","-i",path,"-map","0:v:0","-map","0:a?","-f","null","-"]);
    return {mimeType:expectedMimeType,width:v.width,height:v.height,durationMs,hasAudio:audio.length===1,videoCodec:v.codec_name,...(audio[0]?{audioCodec:audio[0].codec_name}:{})};
  }finally{rmSync(dir,{recursive:true,force:true});}
}};
describe.skipIf(process.env.ZOEBUILD_MEDIA_VARIANT_PILOT!=="1")("MEDIA4E1C private derivative pilot",()=>{
  it("registers four pinned video derivatives and reuses their immutable R2 objects",async()=>{
    try{
      if(process.platform!=="darwin"||process.env.NODE_ENV==="production"||process.env.ZOEBUILD_MEDIA_PILOT_OWNER_ID!==ownerId)throw Error("MEDIA_VARIANT_PILOT_DISABLED");
      const url=new URL(process.env.DATABASE_URL??"");
      if(!["postgres:","postgresql:"].includes(url.protocol)||!["localhost","127.0.0.1","[::1]"].includes(url.hostname)||url.port!=="55432"||url.pathname!=="/learnoir_db"||(url.searchParams.get("schema")??"public")!=="public")throw Error("MEDIA_VARIANT_PILOT_DB_REFUSED");
      const rows=await prisma.$queryRaw<Array<{db:string;addr:string;port:number;schema:string;recovery:boolean}>>`SELECT current_database() AS db, host(inet_server_addr()) AS addr, inet_server_port() AS port,current_schema() AS schema, pg_is_in_recovery() AS recovery`;
      const db=rows[0];if(rows.length!==1||!db||db.db!=="learnoir_db"||!["127.0.0.1","::1"].includes(db.addr)||db.port!==55432||db.schema!=="public"||db.recovery!==false)throw Error("MEDIA_VARIANT_PILOT_DB_REFUSED");
      const access=await loadBuildAccessSnapshot(ownerId);
      if(access.userId!==ownerId||!resolveBuildAccess(access).canEditWithAi)throw Error("MEDIA_VARIANT_PILOT_ENTITLEMENT_REFUSED");
      // Pin all four output files before the first write. No use of the synthetic image-card result.
      const files=profiles.map(p=>{const path=join(root,p[1]);if(!statSync(path).isFile()||statSync(path).size!==p[4])throw Error("MEDIA_VARIANT_PILOT_SIZE_MISMATCH");const bytes=readFileSync(path);if(sha(bytes)!==p[3])throw Error("MEDIA_VARIANT_PILOT_SHA_MISMATCH");return {p,bytes};});
      const bound=createPrismaBuildMediaCatalog();const store=createZoeBuildPrivateR2ObjectStore();const variants=createPrismaBuildMediaVariantCatalog();const variantStore=createZoeBuildPrivateR2VariantStore();
      const input={actorUserId:ownerId,buildProjectId:projectId,assetId,ownership:bound.ownership,catalog:bound.catalog,store,variants,variantStore};
      const original=await readPrivateBuildMedia(input,"video");expect(original?.asset.sha256).toBe(sourceSha);expect(sha(original!.bytes)).toBe(sourceSha);
      for(const {p,bytes} of files){
        const [profileId,,mimeType,sha256,byteLength,width,height,hasAudio]=p;
        const variantIdentity=`project-media-variants/${ownerId}/${projectId}/${assetId}/${sourceSha}/${profileId}`;
        const candidate={variantIdentity,sourceSha256:sourceSha,profileId,providerId:"cloudflare",mimeType,sha256,bytes};
        const record=await commitPrivateBuildMediaVariant({...input,profileId,candidate,inspector});
        expect(record).toMatchObject({sha256,byteLength,width,height,hasAudio,mimeType});
        const cached=await readPrivateBuildMediaVariant({...input,profileId});expect(cached?.variant).toEqual(record);expect(sha(cached!.bytes)).toBe(sha256);
        const replay=await commitPrivateBuildMediaVariant({...input,profileId,candidate,inspector});expect(replay).toEqual(record);
        console.log("VARIANT_READY="+profileId+" BYTES="+byteLength+" ORIGINAL_PRESERVED=YES");
      }
      const after=await readPrivateBuildMedia(input,"video");expect(sha(after!.bytes)).toBe(sourceSha);
      expect(await prisma.buildMediaVariant.count({where:{sourceAssetId:assetId,ownerId,buildProjectId:projectId,sourceSha256:sourceSha}})).toBe(4);
      console.log("MEDIA4E1C_PRIVATE_VARIANTS=PASS NEW_AI_GENERATIONS=0 NEW_TRANSFORMATIONS=0");
    }finally{await prisma.$disconnect();}
  },240000);
});
