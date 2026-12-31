// Local, synthetic hot-path comparison. No provider, filesystem secrets or product rows.
import {resolve} from 'node:path'
import {createRequire} from 'node:module'
import {createCloudflareR2OriginalMultipartStore,createCloudflareR2ManagedBinaryChunkReader,createCloudflareR2ThumbnailStore} from '../../packages/build-application/src/cloudflareR2ObjectStore'
import {authorizeBuildMediaOwner} from '../../packages/build-application/src/projectMediaStorage'
import {evaluateResourceGrowth} from '../../packages/platform-server/src/billing/resourceCapacityPolicy'
const {Pool}=createRequire(new URL('../../packages/db/package.json',import.meta.url))('pg')
const pool=new Pool({host:'127.0.0.1',port:58437,database:'zoe_fresh_baseline1',user:'storage_test',max:8})
const db=await pool.connect()
const stats:any={}
async function bench(name:string,fn:()=>Promise<unknown>,n=200){
 const times=[]
 for(let i=-10;i<n;i++){
   const start=performance.now()
   await fn()
   if(i>=0)times.push(performance.now()-start)
 }
 times.sort((a,b)=>a-b)
 stats[name]=[n,...[.5,.95,.99].map(p=>Number(times[Math.ceil(n*p)-1].toFixed(5)))]
}
try{
 if((await db.query('SHOW data_directory')).rows[0].data_directory!==resolve('.cache/pg'))throw Error('Disposable fixture required')
 await db.query('CREATE TEMP TABLE catalog AS SELECT i AS id,i%100 AS folder, false AS ready FROM generate_series(1,100000) i; CREATE INDEX ON catalog(folder,id); CREATE UNIQUE INDEX ON catalog(id); ANALYZE catalog')
 await bench('list',()=>db.query('SELECT * FROM catalog ORDER BY id LIMIT 41'))
 await bench('folder',()=>db.query('SELECT * FROM catalog WHERE folder=57 ORDER BY id LIMIT 41'))
 await bench('commit',()=>db.query('UPDATE catalog SET ready=NOT ready WHERE id=3'))
 const auth=(actorUserId='owner1')=>authorizeBuildMediaOwner({actorUserId,buildProjectId:'project1',ownership:{getActiveProjectOwnerId:async()=>actorUserId}})
 await bench('admission',async()=>{await auth();evaluateResourceGrowth({included:1n<<30n,purchased:0n,used:64n,reserved:256n},1024n)})
 await bench('authorize',()=>auth())
 await bench('eightOwners',()=>Promise.all(Array.from({length:8},async(_,i)=>{await auth('owner'+i);await pool.query('SELECT $1::int',[i])})))
 const config={accountId:'a'.repeat(32),bucket:'zoebuild-media-test',accessKeyId:'B'.repeat(32),secretAccessKey:'C'.repeat(64)}
 const options={fetchImpl:async()=>new Response(new Uint8Array(65536),{headers:{'content-length':'65536'}})}
 const key='project-media/owner1/project1/asset_12345678/'+'a'.repeat(64)
 const reader=createCloudflareR2ManagedBinaryChunkReader(config,options)
 const thumbnail=createCloudflareR2ThumbnailStore(config,options)
 await bench('firstChunk',async()=>{for await(const _ of reader.readChunks(key))break})
 await bench('thumbnail',()=>thumbnail.read('project-thumbnails/'+'b'.repeat(64)+'/project1/1/homepage-v1'))
 const store=createCloudflareR2OriginalMultipartStore(config,{fetchImpl:async()=>new Response(null,{headers:{etag:'"'+ 'c'.repeat(32)+'"'}})})
 const bytes=new Uint8Array(16*1024*1024)
 const rss=process.memoryUsage().rss
 let high=rss
 const timer=setInterval(()=>{high=Math.max(process.memoryUsage().rss,high)},5)
 try{
  await bench('part16MiB',()=>store.putPart({key,writeId:'a'.repeat(32),uploadId:'fixture',byteLength:bytes.length*128},1,bytes),100)
 }finally{clearInterval(timer)}
 stats.rssDeltaMiB=(high-rss)/1048576
 console.log(JSON.stringify(stats,null,2))
}finally{db.release();await pool.end()}
