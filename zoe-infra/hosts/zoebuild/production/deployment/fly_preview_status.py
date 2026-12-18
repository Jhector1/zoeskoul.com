"""Bounded read-only diagnosis of unresolved Fly preview resource journals.

The existing supervisor owns all provisioning and retirement transitions.
Never acquire its lease, replay a provider mutation, or modify a journal here.
"""
import argparse
import json
import os
import shlex
import deploy as engine
import rehearsal

# Select only fields needed for matching the existing supervisor's inputs.
# In particular never select secretRef itself, the operation lease, or raw config.
SQL = """
SELECT COALESCE(json_agg(x ORDER BY x->>'id'),'[]'::json) FROM (
 SELECT json_build_object(
  'id',r.id,'project',r."buildProjectId",'status',r.status::text,
  'updatedAt',r."updatedAt",'providerRef',r."providerRef",
  'hasSecret',r."secretRef" IS NOT NULL,
  'hostname',r.config->'hostname','organizationId',r.config->'organizationId',
  'organizationSlug',r.config->'organizationSlug','image',r.config->'image',
  'region',r.config->'region','receiverOrigin',r.config->'receiverOrigin',
  'phase',r.config->'phase','operationId',r.config->'operationId',
  'appReceiptId',r.config->'appReceiptId','appNumericId',r.config->'appNumericId',
  'machineId',r.config->'machineId','leaseUntil',r.config->'leaseUntil',
  'nextAt',r.config->'nextAt','retirementPhase',r.config->'retirementPhase',
  'retirementAbsentSince',r.config->'retirementAbsentSince',
  'retirementObservedAt',r.config->'retirementObservedAt'
 ) x
 FROM public."BuildResource" r
 WHERE r.provider='zoebuild-fly-preview-v1'
   AND r.status IN ('requested','provisioning','deleting')
 ORDER BY r.id LIMIT 51
) rows;
"""

# Read-only provider observation. No secret, provider ID, response body, URL,
# operation ID, or raw worker configuration is emitted.
NODE = r"""
const fs=require('node:fs');
const rows=JSON.parse(fs.readFileSync(0,'utf8'));
const env=process.env;
const token=env.ZOEBUILD_FLY_WRITE_TOKEN||'';
const validToken=/^FlyV1 [!-~]{1,8192}$/.test(token);
const phaseSet=new Set(['app','app-created','ip','ip-pending','secret','machine','machine-pending','proof']);
const retirementSet=new Set(['requested','delete-sent','remote-absent']);
const ids=/^[A-Za-z0-9_-]{1,128}$/;
const states=new Set(['created','starting','started','stopping','stopped','replacing','destroying','destroyed','suspending','suspended']);
const safe=(v,set)=>set.has(v)?v:null;
async function get(path){
 if(!/^\/apps\/[a-z0-9-]+(?:\/(?:machines|ip_assignments))?$/.test(path))throw Error('scope');
 const r=await fetch('https://api.machines.dev/v1'+path,{
  method:'GET',headers:{Authorization:token,Accept:'application/json'},
  redirect:'error',cache:'no-store',signal:AbortSignal.timeout(10000)
 });
 if(!r.ok||!r.body){await r.body?.cancel().catch(()=>{});return {http:r.status};}
 const reader=r.body.getReader(),chunks=[];let size=0;
 try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>1048576)throw Error('size');chunks.push(value);}}
 finally{await reader.cancel().catch(()=>{});}
 return {http:r.status,data:JSON.parse(Buffer.concat(chunks).toString('utf8'))};
}
async function observe(r,out){
 const name=typeof r.hostname==='string'&&/^p-[a-z2-7]{2,50}-[a-f0-9]{10}\.fly\.dev$/.test(r.hostname)?r.hostname.slice(0,-8):null;
 if(!name||!validToken||!out.organizationMatches){out.provider='not-queried';return;}
 try{
  const a=await get('/apps/'+name);
  out.appHttp=a.http;
  if(a.http!==200){out.provider=a.http===404?'not-found-unverified':'read-failed';return;}
  const v=a.data;
  out.organizationBinding=v?.organization?.internal_numeric_id===r.organizationId&&v?.organization?.slug===r.organizationSlug;
  out.appBinding=!!r.appReceiptId&&v?.id===r.appReceiptId&&(!r.providerRef||v.id===r.providerRef)&&(!r.appNumericId||v.internal_numeric_id===r.appNumericId)&&v.name===name&&out.organizationBinding;
  if(!out.appBinding){out.provider='binding-unconfirmed';return;}
  out.provider='app-observed';
  const m=await get('/apps/'+name+'/machines');
  out.machinesHttp=m.http;
  if(m.http===200&&Array.isArray(m.data)){
   out.machineCount=m.data.length;
   if(m.data.length===1){
    const x=m.data[0];out.machineState=safe(x.state,states);
    out.machineBinding=(!r.machineId||r.machineId===x.id)&&x?.config?.metadata?.zoebuild_origin===r.operationId&&x.region===r.region&&x?.image_ref?.digest===String(r.image).split('@')[1];
   }
  }
  if(r.phase==='ip'||r.phase==='ip-pending'){
   const a=await get('/apps/'+name+'/ip_assignments');out.ipHttp=a.http;
   if(a.http===200&&Array.isArray(a.data?.ips))out.sharedIpv4Count=a.data.ips.filter(x=>x?.shared===true&&x.egress!==true&&require('node:net').isIP(x.ip)===4).length;
  }
 }catch{out.provider='observation-unavailable';}
}
(async()=>{
 const out=[];
 for(const r of rows){
  if(typeof r.id!=='string'||typeof r.project!=='string'||!ids.test(r.id)||!ids.test(r.project))throw Error('scope');
  const v={id:r.id,project:r.project,status:r.status,updatedAt:r.updatedAt,
    phase:safe(r.phase,phaseSet),retirementPhase:safe(r.retirementPhase,retirementSet),
    hasSecret:r.hasSecret===true,providerBound:!!r.providerRef,receiptBound:!!r.appReceiptId,
    numericBound:Number.isSafeInteger(r.appNumericId)&&r.appNumericId>0,
    leased:Number.isSafeInteger(r.leaseUntil)&&r.leaseUntil>Date.now(),
    scheduledSeconds:Number.isSafeInteger(r.nextAt)?Math.max(0,Math.ceil((r.nextAt-Date.now())/1000)):null,
    organizationMatches:r.organizationId===Number(env.ZOEBUILD_FLY_ORGANIZATION_ID)&&r.organizationSlug===env.ZOEBUILD_FLY_ORGANIZATION,
    deploymentMatches:r.image===env.ZOEBUILD_FLY_GATEWAY_IMAGE&&r.region===env.ZOEBUILD_FLY_REGION&&r.receiverOrigin===env.ZOEBUILD_FLY_RECEIVER_ORIGIN,
    absenceCheckpoint:Number.isSafeInteger(r.retirementAbsentSince),
    terminalAbsenceCheckpoint:Number.isSafeInteger(r.retirementObservedAt)
  };
  await observe(r,v);out.push(v);
 }
 console.log(JSON.stringify({workerTokenConfigured:validToken,workerFlyEnabled:env.ZOEBUILD_PREVIEW_ORIGIN_PROVIDER==='fly',rows:out}));
})().catch(()=>{console.log('FLY_STATUS_WORKER_PROBE_FAILED');process.exitCode=1;});
"""

REMOTE = r"""
import json,os,re,socket,subprocess,sys
D=['/usr/bin/docker','--host','unix:///var/run/docker.sock']
WORKER='zoebuild-web-zoebuild-generation-worker-1'
def need(ok,code):
 if not ok:raise RuntimeError(code)
def out(args,data=None,timeout=30):
 p=subprocess.run(args,input=data,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,timeout=timeout)
 need(p.returncode==0,'FLY_STATUS_COMMAND_FAILED')
 return p.stdout
def worker():
 raw=json.loads(out(D+['container','inspect',WORKER]))
 need(len(raw)==1,'FLY_STATUS_WORKER_IDENTITY')
 v=raw[0];s=v['State']
 need(v['Name']=='/'+WORKER and s['Running'] is True and not s.get('Restarting') and not s.get('Paused'),'FLY_STATUS_WORKER_UNAVAILABLE')
 need(re.fullmatch('[a-f0-9]{64}',v['Id']),'FLY_STATUS_WORKER_IDENTITY')
 return [v['Id'],v['Image'],s['StartedAt'],v['RestartCount']]
def sample(host,cluster,sql,node):
 need(os.geteuid()==0 and socket.gethostname()==host,'FLY_STATUS_HOST_IDENTITY')
 before=worker()
 lines=out(D+['exec','-u','postgres','zoeskoul-postgres17','psql','-X','-w','-Atq','-v','ON_ERROR_STOP=1','-d','zoeskoul','-c',sql]).decode().splitlines()
 need(len(lines)==3 and json.loads(lines[0])=={'db':'zoeskoul','major':17,'system_id':cluster,'primary':True} and lines[1]=='on','FLY_STATUS_DATABASE_IDENTITY')
 rows=json.loads(lines[2]);need(isinstance(rows,list) and len(rows)<=50,'FLY_STATUS_INVENTORY_LIMIT')
 need(all(isinstance(r,dict) and r.get('status') in ('requested','provisioning','deleting') for r in rows),'FLY_STATUS_ROW_SCOPE')
 # Keep external sampling bounded; do not run unbounded provider requests.
 need(len(rows)<=10,'FLY_STATUS_PROVIDER_SAMPLE_LIMIT')
 result=json.loads(out(D+['exec','-i',before[0],'node','-e',node],json.dumps(rows).encode(),timeout=340))
 need(isinstance(result,dict) and len(result.get('rows',[]))==len(rows),'FLY_STATUS_PROBE_RESULT')
 logs=subprocess.run(D+['logs','--since','5m','--tail','2000',before[0]],stdout=subprocess.PIPE,stderr=subprocess.STDOUT,timeout=15)
 markers=('FLY_ORIGIN_PROVISIONING_STEP_UNAVAILABLE','FLY_ORIGIN_RETIREMENT_STEP_UNAVAILABLE','FLY_ORIGIN_PROVISIONING_SCAN_UNAVAILABLE')
 result['workerRecentLogCounts']={k:logs.stdout.count(k.encode()) for k in markers} if logs.returncode==0 else None
 need(worker()==before,'FLY_STATUS_WORKER_CHANGED')
 print('FLY_PREVIEW_EVIDENCE='+json.dumps(result,sort_keys=True),flush=True)
 print('FLY_PREVIEW_STATUS=PASS READ_ONLY=YES NO_PROVIDER_WRITES=YES',flush=True)
if __name__=='__main__':
 try:sample(*sys.argv[1:])
 except Exception as e:
  print('FLY_PREVIEW_STATUS_BLOCKED='+ (str(e) if isinstance(e,RuntimeError) and re.fullmatch('FLY_STATUS_[A-Z_]+',str(e)) else type(e).__name__),file=sys.stderr,flush=True);sys.exit(1)
"""

def dispatch():
    m=engine.manifest(engine.HERE/'release-v1.json')
    sql="BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SET LOCAL statement_timeout='8s'; SET LOCAL lock_timeout='2s'; "+rehearsal.IDENT+"; SELECT current_setting('transaction_read_only'); "+SQL+" ROLLBACK;"
    args=(REMOTE,m['HOSTS']['web'][1],m['PLATFORM_SYSTEM_ID'],sql,NODE)
    command='sudo /usr/bin/python3 -I -B -c '+' '.join(shlex.quote(x) for x in args)
    engine.status_ssh(m,'web',command)

def selftest():
    from unittest.mock import patch
    import subprocess
    env={'__name__':'fixture'}
    exec(compile(REMOTE,'fly-preview-status','exec'),env)
    with patch.object(engine,'status_ssh') as ssh:
        dispatch()
        m,role,command=ssh.call_args.args
        args=shlex.split(command)
        assert role=='web' and args[:5]==['sudo','/usr/bin/python3','-I','-B','-c']
        assert 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY' in args[-2] and args[-2].endswith('ROLLBACK;')
        assert args[-1]==NODE
    subprocess.run(['node','--check'],input=NODE.encode(),check=True)
    # Exercise no-row case and ensure only sanitized flags are printed even
    # with a credential present in the environment.
    p=subprocess.run(['node','-e',NODE],input=b'[]',capture_output=True,check=True,env={**os.environ,'ZOEBUILD_FLY_WRITE_TOKEN':'FlyV1 fixture-secret'})
    result=json.loads(p.stdout);assert result['rows']==[] and result['workerTokenConfigured'] and b'fixture-secret' not in p.stdout
    fixture={"id":"res1","project":"proj1","status":"provisioning","hostname":"p-ab-0123456789.fly.dev","organizationId":1,"organizationSlug":"scope","appReceiptId":"opaque","providerRef":"opaque","phase":"machine-pending","image":"registry.fly.io/gateway@sha256:abc","region":"ord","operationId":"op","hasSecret":True}
    mock="""global.fetch=async(url,options)=>{
      if(options.method!=='GET')throw Error('unexpected method');
      if(url.endsWith('/apps/p-ab-0123456789'))return new Response(JSON.stringify({id:'opaque',name:'p-ab-0123456789',organization:{internal_numeric_id:1,slug:'scope'}}));
      if(url.endsWith('/machines'))return new Response(JSON.stringify([{id:'m1',state:'started',region:'ord',config:{metadata:{zoebuild_origin:'op'}},image_ref:{digest:'sha256:abc'}}]));
      throw Error('unexpected route');
    };"""
    env={**os.environ,'ZOEBUILD_FLY_WRITE_TOKEN':'FlyV1 fixture-secret','ZOEBUILD_FLY_ORGANIZATION_ID':'1','ZOEBUILD_FLY_ORGANIZATION':'scope'}
    def run(row):
        p=subprocess.run(['node','-e',mock+NODE],input=json.dumps([row]).encode(),capture_output=True,check=True,env=env)
        assert b'fixture-secret' not in p.stdout and b'opaque' not in p.stdout
        return json.loads(p.stdout)['rows'][0]
    observed=run(fixture)
    assert observed['appBinding'] and observed['machineBinding'] and observed['machineCount']==1
    assert run({**fixture,'appReceiptId':'wrong'})['provider']=='binding-unconfirmed'
    assert run({**fixture,'organizationId':2})['provider']=='not-queried'
    assert 'method:\'GET\'' in NODE and not any(x in NODE for x in ("method:'POST'","method:'DELETE'","method:'PUT'","method:'PATCH'"))
    print('FLY_PREVIEW_STATUS_SELF_TEST=PASS (read-only dispatch, redaction, syntax; no host access)')

if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('action',choices=('status','self-test'))
    a=p.parse_args()
    if a.action=='status':dispatch()
    else:selftest()
