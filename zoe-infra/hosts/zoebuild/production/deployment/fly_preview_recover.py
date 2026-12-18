"""Explicit, exact-scope recovery for a named Fly Machine create.

Only machine-pending with an empty provider inventory is eligible. The original
journal and secret remain untouched; the existing supervisor must observe,
verify and finish the operation. Never use this for IP creation or retirement.
"""
import argparse, hashlib, json, os, pathlib, re, shlex, subprocess
import deploy as engine
import rehearsal
import fly_preview_status as status

CORE='apps/zoebuild/src/lib/build/reactPreviewFlyProvisionCore.ts'
CORE_SHA='d9751a2a27771aa86cce1736059dd183b0171d22ca9c7e698f608bea4833c338'
ID=r'[A-Za-z0-9_-]{1,48}'
REV=r'[a-f0-9]{40}'

def machine_body(source):
    # Bind the exact previously reviewed canonical machine request. Fail closed
    # on source changes: this recovery is not a second provisioning policy.
    engine.require(hashlib.sha256(source).hexdigest()==CORE_SHA,'FLY_RECOVERY_CORE_REVISION')
    matched=re.findall(r'await port\.api\(path\+"/machines",(\{name:"zoebuild-preview".*?\})\);return;',source.decode())
    engine.require(len(matched)==1,'FLY_RECOVERY_CANONICAL_PAYLOAD')
    return matched[0]

NODE=r"""
const fs=require('node:fs');
const c=JSON.parse(fs.readFileSync(0,'utf8'));
const env=process.env;
function need(ok,code='FLY_RECOVERY_SCOPE'){if(!ok)throw Error(code);}
const token=env.ZOEBUILD_FLY_WRITE_TOKEN||'';
const checkId=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(v);
const host=typeof c.hostname==='string'&&/^p-[a-z2-7]{2,50}-[a-f0-9]{10}\.fly\.dev$/.test(c.hostname)?c.hostname.slice(0,-8):null;
const base='https://api.machines.dev/v1/apps/'+host;
async function call(method,path,body){
 const r=await fetch(base+path,{method,headers:{Authorization:token,Accept:'application/json',...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{}),redirect:'error',cache:'no-store',signal:AbortSignal.timeout(15000)});
 const reader=r.body?.getReader();const chunks=[];let size=0;
 if(reader){try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;need(size<=1048576);chunks.push(value);}}finally{await reader.cancel().catch(()=>{});}}
 let data=null;try{data=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{}
 return {status:r.status,data};
}
(async()=>{
 need(host&&/^FlyV1 [!-~]{1,8192}$/.test(token)&&env.ZOEBUILD_PREVIEW_ORIGIN_PROVIDER==='fly','FLY_RECOVERY_HOST_OR_TOKEN');
 need(c.status==='provisioning'&&c.phase==='machine-pending'&&c.retirementPhase===null&&c.hasSecret===true,'FLY_RECOVERY_JOURNAL_PHASE');
 need(checkId(c.providerRef)&&c.providerRef===c.appReceiptId&&Number.isSafeInteger(c.appNumericId)&&c.appNumericId>0,'FLY_RECOVERY_APP_RECEIPT');
 need(Number.isSafeInteger(c.organizationId)&&c.organizationId>0&&c.organizationId===Number(env.ZOEBUILD_FLY_ORGANIZATION_ID)&&c.organizationSlug===env.ZOEBUILD_FLY_ORGANIZATION,'FLY_RECOVERY_ORGANIZATION');
 need(/^registry\.fly\.io\/[a-z0-9][a-z0-9-]{0,62}@sha256:[a-f0-9]{64}$/.test(c.image)&&c.image===env.ZOEBUILD_FLY_GATEWAY_IMAGE&&/^[a-z]{3}$/.test(c.region)&&c.region===env.ZOEBUILD_FLY_REGION&&typeof c.receiverOrigin==='string'&&c.receiverOrigin===env.ZOEBUILD_FLY_RECEIVER_ORIGIN,'FLY_RECOVERY_WORKER_CONFIGURATION');
 need(/^[a-f0-9-]{36}$/.test(c.operationId),'FLY_RECOVERY_OPERATION_ID');
 need(Number.isSafeInteger(c.secretVersion)&&c.secretVersion>=0,'FLY_RECOVERY_SECRET_VERSION');
 need(c.machineId===null,'FLY_RECOVERY_MACHINE_ALREADY_BOUND');
 need(c.leaseUntil===null||Number.isSafeInteger(c.leaseUntil)&&c.leaseUntil<=Date.now(),'FLY_RECOVERY_LEASE_ACTIVE');
 const a=await call('GET','');
 need(a.status===200&&a.data?.name===host&&a.data.id===c.providerRef&&a.data.internal_numeric_id===c.appNumericId&&a.data.organization?.internal_numeric_id===c.organizationId&&a.data.organization.slug===c.organizationSlug,'FLY_RECOVERY_APP_PROVIDER_BINDING');
 const m=await call('GET','/machines');
 need(m.status===200&&Array.isArray(m.data),'FLY_RECOVERY_MACHINE_INVENTORY');
 if(m.data.length!==0){console.log(JSON.stringify({result:'inventory-not-empty',machineCount:m.data.length,createAttempted:false}));return;}
 const payload=__CANONICAL_MACHINE_BODY__;
 need(payload.name==='zoebuild-preview'&&payload.config.metadata.zoebuild_origin===c.operationId,'FLY_RECOVERY_PAYLOAD');
 if(c.mode==='review'){console.log(JSON.stringify({result:'eligible',machineCount:0,createAttempted:false}));return;}
 need(c.mode==='create','FLY_RECOVERY_MODE');
 let response;
 try{response=await call('POST','/machines',payload);}catch{console.log(JSON.stringify({result:'create-outcome-unknown',createAttempted:true}));return;}
 // Never expose the response body; never retry automatically.
 if(response.status>=200&&response.status<300){
  console.log(JSON.stringify({result:'create-acknowledged',http:response.status,createAttempted:true}));return;
 }
 // Capture only bounded error-description fields, never raw response/config.
 const descriptions=[];
 const allowed=new Set(['error','errors','message','detail','details','description','reason','code','field','path','type']);
 function collect(v,depth=0){
  if(depth>3||descriptions.length>=12)return;
  if(typeof v==='string'){descriptions.push(v.slice(0,512));return;}
  if(Array.isArray(v)){for(const item of v.slice(0,12))collect(item,depth+1);return;}
  if(v&&typeof v==='object'){for(const [k,value] of Object.entries(v))if(allowed.has(k))collect(value,depth+1);}
 }
 collect(response.data);
 const combined=descriptions.join(' | ').slice(0,2048);
 const message=combined.toLowerCase();
 const category=/unique|already.exists|duplicate/.test(message)?'name-conflict':/not allowed|risk control|account restric|suspend|billing|payment|credit card/.test(message)?'account-or-policy':/capacity|insufficient|placement|quota|limit/.test(message)?'capacity':/image|registry|manifest/.test(message)?'image':/secret/.test(message)?'secrets':/authorization|unauthorized|forbidden|permission|access.denied/.test(message)?'permission':/invalid|validation|unprocessable|unsupported|unknown field/.test(message)?'validation':'unclassified';
 // Strip credentials and live identifiers, including configured worker values,
 // before any error description is returned to the operator.
 let safe=combined;
 for(const value of [token,c.providerRef,c.appReceiptId,c.operationId,c.hostname,c.receiverOrigin,...Object.values(env)].filter(v=>typeof v==='string'&&v.length>=8).sort((a,b)=>b.length-a.length)){
  safe=safe.split(value).join('[redacted]');
 }
 safe=safe.replace(/(?:FlyV1|Bearer)\s+[^\s,;"']+/gi,'[credential]')
  .replace(/\b(?:postgres(?:ql)?|redis|https?):\/\/[^\s,;"']+/gi,'[url]')
  .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,'[email]')
  .replace(/\b[A-Fa-f0-9]{24,}\b/g,'[identifier]')
  .replace(/\b[A-Za-z0-9_+/=-]{40,}\b/g,'[opaque]')
  .replace(/[\x00-\x1f\x7f]/g,' ').slice(0,500);
 console.log(JSON.stringify({result:'create-not-confirmed',http:response.status,category,providerError:safe||null,createAttempted:true}));
})().catch(e=>{const code=typeof e?.message==='string'&&/^FLY_RECOVERY_[A-Z_]+$/.test(e.message)?e.message:'FLY_RECOVERY_PROVIDER_OBSERVATION_FAILED';console.log(JSON.stringify({result:'review-blocked',code,createAttempted:false}));});
"""

# Reuse the read-only diagnostic's field selection and host Docker transport.
SQL=status.SQL.replace("'machineId',r.config->'machineId',","'secretVersion',r.config->'secretVersion','machineId',r.config->'machineId',")
SQL=SQL.replace("AND r.status IN ('requested','provisioning','deleting')","AND r.status='provisioning' AND r.id='RESOURCE_ID' AND r.\"buildProjectId\"='PROJECT_ID'")

REMOTE=r"""
import fcntl,json,os,re,socket,stat,subprocess,sys
D=['/usr/bin/docker','--host','unix:///var/run/docker.sock']
WORKER='zoebuild-web-zoebuild-generation-worker-1'
def need(ok,code):
 if not ok:raise RuntimeError(code)
def out(args,data=None,timeout=30):
 p=subprocess.run(args,input=data,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,timeout=timeout)
 if p.returncode!=0:
  if 'psql' in args:code='FLY_RECOVERY_DATABASE_COMMAND_FAILED'
  elif 'node' in args:code='FLY_RECOVERY_WORKER_PROBE_COMMAND_FAILED'
  elif 'container' in args:code='FLY_RECOVERY_CONTAINER_INSPECT_FAILED'
  elif 'image' in args:code='FLY_RECOVERY_IMAGE_INSPECT_FAILED'
  else:code='FLY_RECOVERY_COMMAND_FAILED'
  raise RuntimeError(code)
 return p.stdout
def identity(baseline):
 rows=json.loads(out(D+['container','inspect',WORKER]));need(len(rows)==1,'FLY_RECOVERY_WORKER')
 v=rows[0];s=v['State']
 need(v['Name']=='/'+WORKER and s['Running'] is True and not s.get('Restarting') and not s.get('Paused') and s.get('Health',{}).get('Status') in (None,'healthy'),'FLY_RECOVERY_WORKER')
 images=json.loads(out(D+['image','inspect',v['Image']]))
 need(len(images)==1 and images[0]['Id']==v['Image'] and images[0]['Config']['Labels']['org.opencontainers.image.revision']==baseline,'FLY_RECOVERY_BASELINE_WORKER')
 return [v['Id'],v['Image'],s['StartedAt'],v['RestartCount']]
def sample(cluster,sql,project,resource):
 lines=out(D+['exec','-u','postgres','zoeskoul-postgres17','psql','-X','-w','-Atq','-v','ON_ERROR_STOP=1','-d','zoeskoul','-c',sql]).decode().splitlines()
 need(len(lines)==3 and json.loads(lines[0])=={'db':'zoeskoul','major':17,'system_id':cluster,'primary':True} and lines[1]=='on','FLY_RECOVERY_DB_IDENTITY')
 rows=json.loads(lines[2]);need(len(rows)==1 and rows[0]['id']==resource and rows[0]['project']==project,'FLY_RECOVERY_EXACT_ROW')
 return rows[0]
def main(host,cluster,baseline,sql,node,project,resource,mode):
 need(os.geteuid()==0 and socket.gethostname()==host and mode in ('review','create'),'FLY_RECOVERY_HOST_SCOPE')
 need(re.fullmatch('[A-Za-z0-9_-]{1,48}',project) and re.fullmatch('[A-Za-z0-9_-]{1,48}',resource) and re.fullmatch('[a-f0-9]{40}',baseline),'FLY_RECOVERY_INPUT_SCOPE')
 fd=os.open('/var/lib/zoebuild-deploy/deployment.lock',os.O_RDWR|os.O_NOFOLLOW)
 try:
  st=os.fstat(fd);need(stat.S_ISREG(st.st_mode) and st.st_uid==0 and not st.st_mode&0o077,'FLY_RECOVERY_LOCK_SCOPE')
  fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
  before=identity(baseline)
  row=sample(cluster,sql,project,resource)
  result=json.loads(out(D+['exec','-i',before[0],'node','-e',node],json.dumps(dict(row,mode=mode)).encode(),timeout=75))
  need(type(result) is dict and result.get('result') in ('eligible','inventory-not-empty','create-acknowledged','create-not-confirmed','create-outcome-unknown','review-blocked'),'FLY_RECOVERY_RESPONSE')
  need(identity(baseline)==before,'FLY_RECOVERY_WORKER_DRIFT')
  print('FLY_PREVIEW_RECOVERY_EVIDENCE='+json.dumps(dict(result,project=project,resource=resource),sort_keys=True),flush=True)
  print('FLY_PREVIEW_RECOVERY_NO_JOURNAL_MUTATION=YES NO_AUTOMATIC_RETRY=YES',flush=True)
  if result['result']=='review-blocked' or mode=='create' and result['result'] not in ('create-acknowledged','inventory-not-empty'):sys.exit(1)
 finally:os.close(fd)
if __name__=='__main__':
 try:main(*sys.argv[1:])
 except Exception as e:
  print('FLY_PREVIEW_RECOVERY_BLOCKED='+(str(e) if isinstance(e,RuntimeError) and re.fullmatch('FLY_RECOVERY_[A-Z_]+',str(e)) else type(e).__name__),file=sys.stderr,flush=True);sys.exit(1)
"""

def dispatch(a):
    engine.require(re.fullmatch(ID,a.project_id) and re.fullmatch(ID,a.resource_id) and re.fullmatch(REV,a.baseline_revision),'FLY_RECOVERY_INPUT_SCOPE')
    root=engine.HERE.parents[4]
    # Require exact canonical source parity with the running worker's revision.
    live=subprocess.check_output(['git','show',a.baseline_revision+':'+CORE],cwd=root)
    current=(root/CORE).read_bytes()
    engine.require(live==current,'FLY_RECOVERY_LIVE_CORE_DRIFT')
    node=NODE.replace('__CANONICAL_MACHINE_BODY__',machine_body(current))
    sql="BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SET LOCAL statement_timeout='8s'; SET LOCAL lock_timeout='2s'; "+rehearsal.IDENT+"; SELECT current_setting('transaction_read_only'); "+SQL.replace('RESOURCE_ID',a.resource_id).replace('PROJECT_ID',a.project_id)+" ROLLBACK;"
    m=engine.manifest(engine.HERE/'release-v1.json')
    args=(REMOTE,m['HOSTS']['web'][1],m['PLATFORM_SYSTEM_ID'],a.baseline_revision,sql,node,a.project_id,a.resource_id,'create' if a.confirm_named_machine_create else 'review')
    command='sudo /usr/bin/python3 -I -B -c '+' '.join(shlex.quote(x) for x in args)
    if a.confirm_named_machine_create:engine.ssh(m,'web',command)
    else:engine.status_ssh(m,'web',command)

def selftest():
    root=engine.HERE.parents[4]
    node=NODE.replace('__CANONICAL_MACHINE_BODY__',machine_body((root/CORE).read_bytes()))
    remote={'__name__':'fixture'}
    exec(compile(REMOTE,'fly-preview-recovery','exec'),remote)
    worker={'Name':'/zoebuild-web-zoebuild-generation-worker-1','Id':'a'*64,'Image':'sha256:'+'b'*64,'RestartCount':0,'State':{'Running':True,'StartedAt':'fixture'}}
    image={'Id':worker['Image'],'Config':{'Labels':{'org.opencontainers.image.revision':'c'*40}}}
    remote['out']=lambda args,**kw:json.dumps([worker if 'container' in args else image]).encode()
    assert remote['identity']('c'*40)==[worker['Id'],worker['Image'],'fixture',0]
    try:remote['identity']('d'*40)
    except RuntimeError as e:assert str(e)=='FLY_RECOVERY_BASELINE_WORKER'
    else:raise AssertionError('wrong baseline accepted')
    subprocess.run(['node','--check'],input=node.encode(),check=True)
    cfg={'id':'r','project':'p','status':'provisioning','phase':'machine-pending','retirementPhase':None,'hasSecret':True,'providerRef':'opaque','appReceiptId':'opaque','appNumericId':2,'organizationId':1,'organizationSlug':'scope','image':'registry.fly.io/gateway@sha256:'+'a'*64,'region':'ord','receiverOrigin':'https://receiver.test','operationId':'a'*36,'secretVersion':1,'machineId':None,'leaseUntil':0,'hostname':'p-ab-0123456789.fly.dev','mode':'review'}
    env={**os.environ,'ZOEBUILD_FLY_WRITE_TOKEN':'FlyV1 fixture-secret','ZOEBUILD_PREVIEW_ORIGIN_PROVIDER':'fly','ZOEBUILD_FLY_ORGANIZATION_ID':'1','ZOEBUILD_FLY_ORGANIZATION':'scope','ZOEBUILD_FLY_GATEWAY_IMAGE':cfg['image'],'ZOEBUILD_FLY_REGION':'ord','ZOEBUILD_FLY_RECEIVER_ORIGIN':cfg['receiverOrigin']}
    mock="""let posts=0;global.fetch=async(url,o)=>{
      if(o.method==='POST'){posts++;if(posts!==1)throw Error('duplicate');const b=JSON.parse(o.body);if(b.name!=='zoebuild-preview'||b.min_secrets_version!==1||b.config.metadata.zoebuild_origin!=='a'.repeat(36))throw Error('payload');return process.env.TEST_PROVIDER_ERROR?new Response(process.env.TEST_PROVIDER_ERROR,{status:422}):new Response('{}',{status:201});}
      if(url.endsWith('/machines'))return new Response(process.env.TEST_MACHINES||'[]');
      return new Response(JSON.stringify({name:'p-ab-0123456789',id:'opaque',internal_numeric_id:2,organization:{internal_numeric_id:1,slug:'scope'}}));
    };process.on('exit',()=>console.error('POSTS='+posts));"""
    def run(row,machines='[]',provider_error=''):
        p=subprocess.run(['node','-e',mock+node],input=json.dumps(row).encode(),capture_output=True,env={**env,'TEST_MACHINES':machines,'TEST_PROVIDER_ERROR':provider_error})
        assert b'fixture-secret' not in p.stdout and b'opaque' not in p.stdout
        return json.loads(p.stdout),p.stderr
    v,logs=run(cfg);assert v['result']=='eligible' and b'POSTS=0' in logs
    v,logs=run({**cfg,'mode':'create'});assert v['result']=='create-acknowledged' and b'POSTS=1' in logs
    v,logs=run({**cfg,'mode':'create'},'[{}]');assert v['result']=='inventory-not-empty' and b'POSTS=0' in logs
    for bad,code in (({'phase':'ip-pending'},'FLY_RECOVERY_JOURNAL_PHASE'),({'providerRef':'wrong'},'FLY_RECOVERY_APP_RECEIPT'),({'operationId':'bad'},'FLY_RECOVERY_OPERATION_ID'),({'leaseUntil':10**15},'FLY_RECOVERY_LEASE_ACTIVE'),({'organizationId':2},'FLY_RECOVERY_ORGANIZATION'),({'retirementPhase':'requested'},'FLY_RECOVERY_JOURNAL_PHASE'),({'secretVersion':None},'FLY_RECOVERY_SECRET_VERSION')):
        v,logs=run({**cfg,**bad,'mode':'create'});assert v['result']=='review-blocked' and v['code']==code and b'POSTS=0' in logs
    v,logs=run({**cfg,'mode':'create'},provider_error=json.dumps({'errors':[{'message':'You are not allowed to create machines','detail':'FlyV1 fixture-secret'}],'config':{'secret':'NEVER_PRINT_CONFIG'}}))
    assert v['http']==422 and v['category']=='account-or-policy' and 'not allowed' in v['providerError'] and 'fixture-secret' not in v['providerError'] and 'NEVER_PRINT_CONFIG' not in v['providerError'] and b'POSTS=1' in logs
    print('FLY_PREVIEW_RECOVERY_SELF_TEST=PASS (canonical body, review, named create, inventory, identity, lease; mocked provider)')

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action',choices=('recover','self-test'))
    parser.add_argument('--project-id')
    parser.add_argument('--resource-id')
    parser.add_argument('--baseline-revision')
    parser.add_argument('--confirm-named-machine-create',action='store_true')
    a=parser.parse_args()
    if a.action=='self-test':
        engine.require(not any((a.project_id,a.resource_id,a.baseline_revision,a.confirm_named_machine_create)),'FLY_RECOVERY_SELF_TEST_SCOPE')
        selftest()
    else:
        engine.require(all((a.project_id,a.resource_id,a.baseline_revision)),'FLY_RECOVERY_SCOPE_REQUIRED')
        dispatch(a)
