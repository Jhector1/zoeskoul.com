// Run as the image's node user, with synthetic files on tmpfs and no network.
import assert from 'node:assert/strict'
import {mkdirSync,writeFileSync,chmodSync} from 'node:fs'
import {spawn,spawnSync} from 'node:child_process'
import {once} from 'node:events'
import {setTimeout as wait} from 'node:timers/promises'
assert.equal(process.getuid(),1000)
assert.equal(process.versions.node.split('.')[0],'22')
const dir=process.env.HOME+'/.zoeskoul/secrets/'
mkdirSync(dir,{recursive:true})
for(const bucket of ['media','publish']){
  writeFileSync(dir+'zoebuild-'+bucket+'-r2.json',JSON.stringify({
    accountId:'0'.repeat(32),bucket:'fixture-'+bucket,accessKeyId:'a'.repeat(32),secretAccessKey:'b'.repeat(64)
  }),{mode:0o600})
}
const args=['--import','tsx','src/main.ts']
const env={...process.env,ZOESTORAGE_BUILD_SECRET:'a'.repeat(64),ZOESTORAGE_AI_SECRET:'b'.repeat(64),
  ZOESTORAGE_PUBLICATION_ENABLED:'1',ZOESTORAGE_DATABASE_URL:'postgresql://zoestorage_runtime:fixture@127.0.0.1:1/fixture'}
function rejects(override,reason){
  const child=spawnSync('node',args,{env:{...env,...override},timeout:10000})
  assert.equal(child.status,1)
  assert(child.stderr.toString().includes(reason))
}
rejects({ZOESTORAGE_DATABASE_URL:'postgresql://postgres:x@localhost/db'},'STORAGE_DATABASE_CONFIGURATION')
rejects({ZOESTORAGE_AI_SECRET:env.ZOESTORAGE_BUILD_SECRET},'STORAGE_CONFIGURATION')
const media=dir+'zoebuild-media-r2.json'
chmodSync(media,0o644)
rejects({},'BUILD_MEDIA_R2_SECRET_FILE_UNSAFE')
chmodSync(media,0o600)
const child=spawn('node',args,{env,stdio:'inherit'})
const exit=once(child,'exit')
try{
  let status
  for(let i=0;i<60&&child.exitCode===null;i++){
    try{status=(await fetch('http://127.0.0.1:8078/ready',{signal:AbortSignal.timeout(1000)})).status;break}
    catch{await wait(200)}
  }
  assert.equal(status,503,'Must listen and refuse readiness without database')
}finally{child.kill('SIGTERM')}
assert.deepEqual(await exit,[0,null])
