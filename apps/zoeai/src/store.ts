import {createCipheriv,createDecipheriv,randomBytes} from 'node:crypto'
import {EventEmitter} from 'node:events'
import type {Pool,PoolClient} from 'pg'
import {capabilities,lanes,digest,isTerminalFrame,type Scope,type Dispatch,type Frame,type Lane} from '@zoeskoul/ai-client/protocol'

export class Refused extends Error {
  constructor(readonly status=403){super('ZOEAI_REFUSED')}
}
export function limit(name:string,fallback:number,max:number){
  const value=Number(process.env['ZOEAI_'+name]??fallback)
  if(!Number.isInteger(value)||value<1||value>max)throw Error('ZOEAI_INVALID_LIMIT')
  return value
}
export function policy(lane:Lane){
  const key=lane.toUpperCase().replaceAll('-','_')
  return {capacity:limit(key+'_CAPACITY',128,10000),parallel:limit(key+'_PARALLEL',4,128),
    timeout:limit(key+'_SECONDS',lane==='interactive'?85:270,290)}
}
export function providerLimit(provider:string){return limit(provider.toUpperCase()+'_PARALLEL',8,512)}

const latencySensitiveLanes:readonly Lane[]=['interactive','live-edit']
function providerCapacity(provider:string){
  const total=providerLimit(provider)
  // Keep shared headroom for foreground work while preserving at least one
  // background slot. A single-slot provider cannot offer isolation.
  const reserved=Math.min(2,Math.floor(total/2))
  return {total,background:total-reserved}
}

type Job={scope:Scope,dispatch:Dispatch}
type Row={id:string,scope:string,fingerprint:string,payload:string,state:string,cursor:number,deadline:Date,created:Date,started:Date}
export class Store {
  constructor(readonly pool:Pool,private key:Buffer){
    if(key.length!==32)throw Error('ZOEAI_DATA_KEY_REQUIRED')
  }
  // LISTEN is a wake-up hint only. The signed cursor and PostgreSQL rows
  // remain authoritative across reconnects, lost notifications and restarts.
  private readonly wake=new EventEmitter().setMaxListeners(0)
  private listening=false
  private readonly changes=new Map<Lane,number>()
  revision(lane:Lane){return this.changes.get(lane)??0}
  async waitForWork(lane:Lane,revision:number){
    if(revision!==this.revision(lane))return
    await new Promise<void>(resolve=>{
      const done=()=>{
        clearTimeout(timer)
        this.wake.off(lane,done)
        resolve()
      }
      const timer=setTimeout(done,this.listening?500:120)
      this.wake.once(lane,done)
    })
  }
  async listen(channel:'zoeai_frame'|'zoeai_queue'='zoeai_frame'){
    const conn=await this.pool.connect()
    conn.on('notification',({payload})=>{
      if(payload?.startsWith('zb-'))this.wake.emit(payload)
      else if(payload&&lanes.includes(payload as Lane)){
        const lane=payload as Lane
        this.changes.set(lane,this.revision(lane)+1)
        this.wake.emit(lane)
      }
    })
    conn.on('error',()=>{this.listening=false;console.error('ZOEAI_NOTIFY_UNAVAILABLE')})
    await conn.query(channel==='zoeai_frame'?'LISTEN zoeai_frame':'LISTEN zoeai_queue')
    this.listening=true
    return async()=>{
      if(this.listening)await conn.query('UNLISTEN *').catch(()=>{})
      this.listening=false
      conn.release(true)
    }
  }
  async waitForFrame(id:string,cursor:number){
    // A cursor check after registering covers the read-to-subscribe race.
    await new Promise<void>((resolve,reject)=>{
      const done=()=>{
        clearTimeout(timer)
        this.wake.off(id,done)
        resolve()
      }
      const timer=setTimeout(done,this.listening?500:40)
      this.wake.once(id,done)
      void this.pool.query('SELECT 1 FROM "ZoeAiAttempt" WHERE id=$1 AND (cursor>$2 OR finished IS NOT NULL)',[id,cursor])
        .then(r=>{if(r.rowCount)done()},e=>{reject(e);done()})
    })
  }
  private seal(aad:string,data:unknown){
    const iv=randomBytes(12),c=createCipheriv('aes-256-gcm',this.key,iv)
    c.setAAD(Buffer.from(aad))
    return Buffer.concat([iv,c.update(JSON.stringify(data)),c.final(),c.getAuthTag()]).toString('base64')
  }
  private open(aad:string,value:string){
    const bytes=Buffer.from(value,'base64')
    const d=createDecipheriv('aes-256-gcm',this.key,bytes.subarray(0,12))
    d.setAAD(Buffer.from(aad))
    d.setAuthTag(bytes.subarray(-16))
    return JSON.parse(Buffer.concat([d.update(bytes.subarray(12,-16)),d.final()]).toString())
  }
  private async transaction<T>(fn:(db:PoolClient)=>Promise<T>){
    const db=await this.pool.connect()
    try{
      await db.query('BEGIN')
      const result=await fn(db)
      await db.query('COMMIT')
      return result
    }catch(error){await db.query('ROLLBACK');throw error}finally{db.release()}
  }
  async nonce(value:string){
    if(!(await this.pool.query(`INSERT INTO "ZoeAiNonce" VALUES ($1,now()+interval '2 minutes') ON CONFLICT DO NOTHING`,[value])).rowCount)throw new Refused()
  }
  async submit(scope:Scope,dispatch:Dispatch){
    const {lane,product}=capabilities[scope.capability],p=policy(lane)
    const hash=digest(scope),fingerprint=digest(dispatch)
    const data=this.seal(dispatch.id+hash,{scope,dispatch})
    return this.transaction(async db=>{
      await db.query('SELECT pg_advisory_xact_lock(hashtext($1))',['zoeai:'+lane])
      const existing=await db.query<Row>('SELECT scope,fingerprint FROM "ZoeAiAttempt" WHERE id=$1',[dispatch.id])
      if(existing.rowCount){
        const prior=existing.rows[0]!
        if(prior.scope!==hash||prior.fingerprint!==fingerprint)throw new Refused(409)
        return
      }
      const size=await db.query(`SELECT count(*)::int AS n FROM "ZoeAiAttempt" WHERE lane=$1 AND finished IS NULL`,[lane])
      if(size.rows[0].n>=p.capacity)throw new Refused(429)
      await db.query(`INSERT INTO "ZoeAiAttempt"(id,scope,fingerprint,tenant,product,lane,provider,payload,state,deadline)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,'pending',now()+$9 * interval '1 second')`,
        [dispatch.id,hash,fingerprint,digest([scope.workspaceId,scope.userId]),product,lane,dispatch.provider,data,p.timeout])
      await db.query("SELECT pg_notify('zoeai_queue',$1)",[lane])
    })
  }
  async claim(lane:Lane){
    const row=await this.transaction(async db=>{
      await db.query('SELECT pg_advisory_xact_lock(hashtext($1))',['zoeai:'+lane])
      // Prefer tenants with fewer active jobs. Serialize only claim decisions.
      const choices=await db.query<Row & {provider:string}>(`WITH active AS (
          SELECT tenant,count(*) AS n FROM "ZoeAiAttempt" WHERE lane=$1 AND state IN ('running','cancelling') GROUP BY tenant
        ), ranked AS (
          SELECT a.id,a.provider,a.created,coalesce(active.n,0) AS load,
            row_number() OVER (PARTITION BY a.provider ORDER BY coalesce(active.n,0),a.created,a.id) AS rn
          FROM "ZoeAiAttempt" a LEFT JOIN active USING(tenant)
          WHERE lane=$1 AND state='pending' AND deadline>now() AND (SELECT coalesce(sum(n),0) FROM active)<$2
        ) SELECT id,provider FROM ranked WHERE rn=1 ORDER BY load,created`,[lane,policy(lane).parallel])
      for(const candidate of choices.rows){
        const locked=await db.query('SELECT pg_try_advisory_xact_lock(hashtext($1)) AS ok',['zoeai:provider:'+candidate.provider])
        if(!locked.rows[0].ok)continue
        const {total,background}=providerCapacity(candidate.provider)
        // One aggregate under the existing provider lock enforces both the
        // global cap and the shared background ceiling, across all lanes.
        // Cancelling attempts occupy capacity until a terminal commit.
        const result=await db.query<Row>(`UPDATE "ZoeAiAttempt" SET state='running',started=now()
          WHERE id=$1 AND state='pending' AND deadline>now() AND
          (SELECT count(*)<$3 AND ($4::boolean OR count(*) FILTER (WHERE NOT (lane=ANY($5::text[])))<$6)
           FROM "ZoeAiAttempt" WHERE provider=$2 AND state IN ('running','cancelling')) RETURNING *`,
          [candidate.id,candidate.provider,total,latencySensitiveLanes.includes(lane),latencySensitiveLanes,background])
        if(result.rowCount)return result.rows[0]
      }
    })
    if(!row)return
    const job=this.open(row.id+row.scope,row.payload) as Job
    if(job.dispatch.id!==row.id||digest(job.scope)!==row.scope||digest(job.dispatch)!==row.fingerprint)throw Error('ZOEAI_BINDING')
    return {...job,deadline:row.deadline,wait:row.started.getTime()-row.created.getTime()}
  }
  async append(id:string,frame:Frame){
    const final=isTerminalFrame(frame)
    await this.transaction(async db=>{
      const row=(await db.query<Row & {lane:Lane,provider:string}>(`UPDATE "ZoeAiAttempt" SET cursor=cursor+1,
        payload=CASE WHEN $2 THEN NULL ELSE payload END,
        finished=CASE WHEN $2 THEN now() ELSE NULL END,
        state=CASE WHEN NOT $2 THEN state WHEN $3 IN ('result','media') THEN 'completed'
          WHEN state='cancelling' THEN 'cancelled' WHEN $3 IN ('interrupted','failed') THEN 'interrupted' ELSE 'failed' END
        WHERE id=$1 AND state IN ('running','cancelling') RETURNING scope,cursor,lane,provider`,[id,final,frame.kind==='media'&&frame.result.state==='failed'?'rejected':frame.kind])).rows[0]
      if(!row)throw new Refused(409)
      await db.query('INSERT INTO "ZoeAiFrame" VALUES ($1,$2,$3)',[id,row.cursor,this.seal(id+row.scope+row.cursor,frame)])
      if(final){
        // A terminal commit releases lane and provider capacity. Notify only
        // lanes with eligible waiting work; the claim transaction still owns
        // admission, and polling covers missed notifications or sweep recovery.
        await db.query(`SELECT pg_notify(channel,payload) FROM (
          SELECT 'zoeai_frame' AS channel,$1::text AS payload
          UNION ALL
          SELECT DISTINCT 'zoeai_queue',lane FROM "ZoeAiAttempt"
            WHERE state='pending' AND deadline>now() AND (lane=$2 OR provider=$3)
        ) AS notifications`,[id,row.lane,row.provider])
      }else await db.query("SELECT pg_notify('zoeai_frame',$1)",[id])
    })
  }
  async status(id:string,scope:Scope,cancel=false){
    const args=[id,digest(scope)]
    if(cancel)await this.pool.query(`UPDATE "ZoeAiAttempt" SET state=CASE WHEN state='pending' THEN 'cancelled' ELSE 'cancelling' END,
      finished=CASE WHEN state='pending' THEN now() ELSE NULL END,payload=NULL
      WHERE id=$1 AND scope=$2 AND state IN ('pending','running')`,args)
    const row=(await this.pool.query(`SELECT state,cursor,finished,fingerprint FROM "ZoeAiAttempt" WHERE id=$1 AND scope=$2`,args)).rows[0]
    if(!row)throw new Refused(404)
    return row
  }
  async frames(id:string,scope:Scope,after:number){
    const hash=digest(scope)
    const rows=await this.pool.query(`SELECT f.cursor,f.payload FROM "ZoeAiFrame" f JOIN "ZoeAiAttempt" a ON a.id=f.attempt
      WHERE a.id=$1 AND a.scope=$2 AND f.cursor>$3 ORDER BY f.cursor LIMIT 8`,[id,hash,after])
    return rows.rows.map(r=>({cursor:r.cursor,frame:this.open(id+hash+r.cursor,r.payload) as Frame}))
  }
  async maintain(){
    // No lease stealing after possible dispatch. Preserve a tombstone against replay.
    await this.pool.query(`UPDATE "ZoeAiAttempt" SET finished=now(),payload=NULL,
       state=CASE WHEN state='pending' THEN 'failed' ELSE 'interrupted' END
       WHERE finished IS NULL AND deadline<now()-interval '10 seconds'`)
    await this.pool.query(`DELETE FROM "ZoeAiFrame" WHERE attempt IN
      (SELECT id FROM "ZoeAiAttempt" WHERE finished<now()-interval '24 hours' OR (lane='media-generation' AND finished<now()-interval '5 minutes'))`)
    await this.pool.query(`DELETE FROM "ZoeAiNonce" WHERE expires<now()`)
  }
}
