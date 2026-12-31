import {readFileSync,readdirSync} from 'node:fs'
import {resolve,relative,dirname} from 'node:path'
import {fileURLToPath} from 'node:url'
import {it,expect} from 'vitest'
import ts from 'typescript'

const root=fileURLToPath(new URL('../../../',import.meta.url))
const b='apps/zoebuild/src/lib/build/'
// These writers share a source-head transaction, an execution claim or a
// publication/retirement journal. Each requires explicit architectural review.
const productWrites=new Set([
  'catalogSourceLifecycle','managedBinaryUploadJournal','managedCatalogProjection',
  'ownedOriginalPurge','zoeOriginalMultipartAdvance','managedBinaryReclamation',
  'managedBinarySourceWriter','projectDeletionCommand','projectThumbnail','tanstackPublishArtifact'
].map(n=>b+n+'.ts').concat('apps/zoemail/src/inventory.ts'))
const dbMutation=/\.(?:buildMediaAsset|buildMediaVariant|buildMediaMultipartPart|buildMediaMultipartUpload|buildProjectFileFolder|mailPrivateObject|platformResourceReservation)\s*\.\s*(?:upsert|create|delete|update)|\.(?:putIfAbsent|putVerified|removeNative|removeThumbnail|putPart|putChunksIfAbsent)\s*\(/
const runtime=/createCloudflareR2|readPrivateR2Configuration|AWS4-HMAC-SHA256|r2\.cloudflarestorage\.com|\bS3Client\b/
const competing=/\b(?:function|class|const)\s+(?:planR2Multipart|createDurableOriginalMultipart|verifyCompletedOriginalPurge|evaluateResourceGrowth|evaluateResourceCapacity|reservePlatformResourceInTransaction|buildMediaObjectKey|variantKey|publicationKey|thumbnailKey)\b\s*(?:\(|=\s*(?:async\s+)?\()/
function issue(file:string,code:string){
  const shared=file.startsWith('packages/storage-core/')||file.startsWith('packages/platform-server/src/storage/')
  if(!shared&&dbMutation.test(code)&&!productWrites.has(file))return 'unjournaled writer'
  if(!shared&&!file.startsWith('packages/build-contracts/')&&(competing.test(code)||/\x60(?:project-media(?:-variants)?|published-artifacts|project-thumbnails|mail-private\/v1)\/\$\{/.test(code)))return 'parallel policy'
  if(!shared&&runtime.test(code))return 'direct transport'
  if(!/zoestorage|aws-sdk|cloudflareR2|cloudflare-r2|storage-core/.test(code))return
  // Scan barrels as well as entry points. Review direct imports and re-exports, including literal dynamic paths.
  for(const {fileName:name} of ts.preProcessFile(code,true,true).importedFiles){
    const target=name.startsWith('.')?relative(root,resolve(root,dirname(file),name)):name
    if(/(?:^|\/)zoestorage(?:\/|$)|@aws-sdk\/client-s3|aws-sdk\/clients\/s3/.test(target))return 'service dependency'
    if(file.startsWith('apps/')&&/(?:storage-core\/(?:src\/)?(?:cloudflareR2|buildPorts)|build-application\/cloudflare-r2)/.test(target)&&
      !(file===b+'cloudflareR2MediaServer.ts'&&target==='@zoeskoul/build-application/cloudflare-r2-server-config'))return 'private adapter'
  }
}
it('rejects direct and transitive service barrels, duplicate keys, writers and policies',()=>{
  for(const code of ['export * from "../../../apps/zoestorage/src/main"',
    'import("@aws-sdk/client-s3")','import("@zoeskoul/storage-core/buildPorts")','export * from "@zoeskoul/storage-core/cloudflareR2ObjectStore"',
    'db.buildMediaAsset.updateMany({})','function evaluateResourceGrowth(){}',
    'const k=\x60project-media/\x24{owner}\x60'])
    expect(issue('apps/example/src/file.ts',code)).toBeTruthy()
})
it('keeps storage policies and object writes at reviewed boundaries',()=>{
  const errors:string[]=[]
  for(const base of ['apps','packages']){
    for(const pkg of readdirSync(resolve(root,base),{withFileTypes:true})){
      if(!pkg.isDirectory()||pkg.name==='zoestorage')continue
      const dir=resolve(root,base,pkg.name,'src')
      let files:string[]
      try{files=readdirSync(dir,{recursive:true,encoding:'utf8'})}catch(e){
        if((e as NodeJS.ErrnoException).code==='ENOENT')continue
        throw e
      }
      for(const file of files){
        if(!/\.[cm]?[jt]sx?$/.test(file)||/\.(?:test|spec)\./.test(file))continue
        const path=relative(root,resolve(dir,file)),error=issue(path,readFileSync(resolve(dir,file),'utf8'))
        if(error)errors.push(path+' '+error)
      }
    }
  }
  expect(errors).toEqual([])
},60000)
