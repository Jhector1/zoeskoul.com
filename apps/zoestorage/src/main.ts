import {retirementAuthority,dispatched,fencedMultipart} from './retirementAuthority'
import {createCloudflareR2NativeReclamationStore,createCloudflareR2ThumbnailReclamationStore,createCloudflareR2OrphanRemoval} from '@zoeskoul/storage-core/cloudflareR2ObjectStore'
import {objectAuthority} from './objectAuthority'
import {createCloudflareR2MediaInventoryReader,createCloudflareR2ManagedBinaryChunkReader,createCloudflareR2PublishInventoryReader} from '@zoeskoul/storage-core/cloudflareR2ObjectStore'
import {Pool} from 'pg'
import {secret} from '@zoeskoul/storage-client/protocol'
import {readPrivateR2Configuration} from '@zoeskoul/storage-core/cloudflareR2ServerConfig'
import {createCloudflareR2PublishBundleStore,createCloudflareR2ThumbnailStore,createCloudflareR2PrivateObjectStore,createCloudflareR2VariantStore,createCloudflareR2OriginalMultipartStore,createCloudflareR2MailObjectStore} from '@zoeskoul/storage-core/cloudflareR2ObjectStore'
import {authority} from './authority'
import {gateway} from './http'
import {mailAuthority} from './mailAuthority'
import {originalWrites} from './originalWrites'
import {thumbnailAuthority} from './thumbnailAuthority'
import {publicationAuthority} from './publicationAuthority'

function databaseUrl(){
  try{return new URL(process.env.ZOESTORAGE_DATABASE_URL??'')}
  catch{throw Error('STORAGE_DATABASE_CONFIGURATION')}
}
const url=databaseUrl()
if(url.protocol!=='postgresql:'||url.username!=='zoestorage_runtime'||!url.password||url.search||url.hash||
   !/^\/[a-zA-Z0-9_]+$/.test(url.pathname))throw Error('STORAGE_DATABASE_CONFIGURATION')
const keys={build:secret('build'),ai:secret('ai'),source:process.env.ZOESTORAGE_SOURCE_SECRET===undefined?undefined:secret('source'),hosting:process.env.ZOESTORAGE_HOSTING_SECRET===undefined?undefined:secret('hosting')}
const config=readPrivateR2Configuration('builder-media')
const db=new Pool({connectionString:url.href,max:10,connectionTimeoutMillis:3000,statement_timeout:5000})
db.on('error',()=>console.error('STORAGE_DB_DISCONNECTED'))
const originals=fencedMultipart(db,createCloudflareR2OriginalMultipartStore(config))
const images=createCloudflareR2PrivateObjectStore(config),variants=createCloudflareR2VariantStore(config)
const service=authority(db,{images,variants,originals},keys.build)
// Disabled until the separately reviewed tenant worker cutover. Never use
// builder-media credentials for Mail, nor fall back on missing Mail config.
const mode=process.env.ZOESTORAGE_MAIL_ENABLED
if(mode!==undefined&&mode!=='0'&&mode!=='1')throw Error('STORAGE_MAIL_CONFIGURATION')
const mailConfig=mode==='1'?readPrivateR2Configuration('mail'):undefined
const mail=mailConfig&&mailAuthority(db,mailConfig.accountId+'/'+mailConfig.bucket,
  scope=>createCloudflareR2MailObjectStore(mailConfig,scope))
if(mailConfig&&mailConfig.bucket===config.bucket&&mailConfig.accountId===config.accountId)throw Error('STORAGE_MAIL_CONFIGURATION')
const publicationMode=process.env.ZOESTORAGE_PUBLICATION_ENABLED
if(publicationMode!==undefined&&publicationMode!=='0'&&publicationMode!=='1')throw Error('STORAGE_PUBLICATION_CONFIGURATION')
const publicationConfig=publicationMode==='1'?readPrivateR2Configuration('builder-publish'):undefined
if(publicationConfig&&[config,mailConfig].some(c=>c&&c.accountId===publicationConfig.accountId&&c.bucket===publicationConfig.bucket))throw Error('STORAGE_PUBLICATION_CONFIGURATION')
const bundles=publicationConfig&&createCloudflareR2PublishBundleStore(publicationConfig)
const publication=bundles&&publicationAuthority(db,{readChunks:bundles.readChunks,
  putStreamIfAbsent:input=>dispatched(db,input.key,'publication',()=>bundles.putStreamIfAbsent(input))})
const objects=objectAuthority(db,{original:images,variant:variants,chunks:createCloudflareR2ManagedBinaryChunkReader(config),
  media:createCloudflareR2MediaInventoryReader(config),publication:publicationConfig&&createCloudflareR2PublishInventoryReader(publicationConfig)})
const screens=createCloudflareR2ThumbnailStore(config)
const thumbnails=thumbnailAuthority(db,{...screens,
  replace:input=>dispatched(db,input.key,'thumbnail',()=>screens.replace(input)),
  putIfAbsent:input=>dispatched(db,input.key,'thumbnail',()=>screens.putIfAbsent(input))})
const reclaim=process.env.ZOESTORAGE_RECLAMATION_ENABLED
if(reclaim!==undefined&&reclaim!=='0'&&reclaim!=='1')throw Error('STORAGE_RECLAMATION_CONFIGURATION')
const retirement=reclaim==='1'?retirementAuthority(db,{
  multipart:originals,media:createCloudflareR2MediaInventoryReader(config),
  ...createCloudflareR2NativeReclamationStore(config),...createCloudflareR2ThumbnailReclamationStore(config),
  removeVariant:createCloudflareR2OrphanRemoval(config,'variant'),
  publication:publicationConfig&&{...createCloudflareR2PublishInventoryReader(publicationConfig),remove:createCloudflareR2OrphanRemoval(publicationConfig,'publication')}
}):undefined
const api=gateway(db,keys,service,mail,originalWrites(db,originals),thumbnails,publication,objects,retirement)
let maintenance:Promise<void>|undefined
const timer=setInterval(()=>{
  if(maintenance)return
  maintenance=(async()=>{
    await db.query(`DELETE FROM "ZoeStorageNonce" WHERE nonce IN
      (SELECT nonce FROM "ZoeStorageNonce" WHERE expires<now() ORDER BY expires LIMIT 5000)`)
    if(mail)await db.query('SELECT public.mail_storage_prune()')
  })().catch(()=>console.error('STORAGE_CLEANUP_DEFERRED')).finally(()=>{maintenance=undefined})
},60_000)
api.server.listen(8078,process.env.ZOESTORAGE_BIND==='private'?'0.0.0.0':'127.0.0.1')
let draining=false
async function shutdown(){
  if(draining)return
  draining=true
  clearInterval(timer)
  await api.drain()
  await maintenance
  await db.end()
}
process.on('SIGTERM',shutdown)
process.on('SIGINT',shutdown)
