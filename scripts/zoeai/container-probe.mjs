// Synthetic, isolated network only. The worker must refuse an unfunded request.
import assert from 'node:assert/strict'
import {Pool} from 'pg'
import {client} from '@zoeskoul/ai-client/client'
import {Store} from './src/store.ts'
const db=new Pool({connectionString:process.env.ZOEAI_DATABASE_URL})
try{
  const id='zb-11111111-1111-4111-8111-111111111111'
  const {rows:[{sessionHash}]}=await db.query('SELECT "sessionHash" FROM "ZoeAiActiveGrant" WHERE "userId"=$1',['owner'])
  const scope={userId:'owner',workspaceId:'owner',projectId:'site',capability:'website.edit',sessionHash,revision:2,expiresAt:4102444800000}
  const api=client(scope)
  assert.equal((await fetch(process.env.ZOEAI_INTERNAL_URL+'/v1/models')).status,403)
  assert.ok((await api.capabilities()).length)
  if(process.env.MODE==='submit'){
    await new Store(db,Buffer.from(process.env.ZOEAI_DATA_KEY,'hex')).submit(scope,{
      id,request:{user:'Offline',schemaName:'test',system:'Fixture only'},provider:'openai',model:'fixture',summary:false,commentary:false})
    assert.equal((await api.status(id)).state,'pending')
  }else{
    const frames=[]
    for await(const data of api.events(id,0,AbortSignal.timeout(30000)))frames.push(data.frame.kind)
    assert.deepEqual(frames,['failed'])
  }
}finally{await db.end()}
