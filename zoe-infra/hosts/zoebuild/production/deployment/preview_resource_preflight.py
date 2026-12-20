"""Read-only ZoeBuild Runner resource evidence through canonical deployment SSH.

No budget is approved here: current host availability is a sample, not a
reservation. No secret, customer identity, workspace path or raw env is emitted.
"""
import argparse,json,pathlib,re,shlex,subprocess,sys
import deploy as engine

REMOTE=r'''import json,os,pathlib,pwd,re,socket,stat,subprocess,sys
P=pathlib.Path
ROOT=['/usr/bin/docker','--host','unix:///var/run/docker.sock']
NAME='zoebuild-runner-runner-1'
KEYS=('MAX_ACTIVE_SESSIONS_PER_USER','RUNNER_MAX_CONCURRENT_PER_ACTOR','RUNNER_MAX_CONCURRENT_GLOBAL','RUNNER_BUILD_MEMORY_LIMIT_MB','RUNNER_BUILD_CPU_QUOTA','RUNNER_PREVIEW_INSTALL_MEMORY_LIMIT_MB','RUNNER_PREVIEW_BUDGET_MEMORY_MIB','RUNNER_PREVIEW_BUDGET_CPU_MILLIS')
REF=r'ghcr.io/jhector1/zoeskoul-runner@sha256:[a-f0-9]{64}'

def need(ok,code):
 if not ok:raise RuntimeError(code)

def output(args):
 return subprocess.check_output(args,stdin=subprocess.DEVNULL,stderr=subprocess.DEVNULL,text=True,timeout=30).strip()

def inspect(d,kind,value):
 result=json.loads(output(d+[kind,'inspect',value]));need(isinstance(result,list) and len(result)==1,'PREVIEW_RESOURCE_INSPECT');return result[0]

def policy(row):
 env={}
 for raw in row['Config']['Env']:
  k,sep,v=raw.partition('=')
  if k not in KEYS and k!='RUNNER_EXECUTION_POOL':continue
  need(sep and k not in env,'PREVIEW_RESOURCE_ENV_DUPLICATE');env[k]=v
 need(env.get('RUNNER_EXECUTION_POOL')=='zoebuild','PREVIEW_RESOURCE_POOL')
 result={}
 for k in KEYS:
  v=env.get(k);need(v is None or re.fullmatch(r'[1-9][0-9]{0,8}',v),'PREVIEW_RESOURCE_ENV_INVALID');result[k]=int(v) if v is not None else None
 return result

def preview_domain(row):
 # Report only known public suffixes, never arbitrary environment values.
 values=[raw.partition('=')[2] for raw in row['Config']['Env']
         if raw.partition('=')[0]=='ZOEBUILD_APPLICATION_PREVIEW_DOMAIN']
 need(len(values)<=1,'PREVIEW_RESOURCE_DOMAIN_DUPLICATE')
 if not values:return 'missing'
 return values[0] if values[0] in ('pages.dev','fly.dev') else 'other'

def identity(row):
 s=row['State'];need(row['Name']=='/'+NAME and s['Running'] is True and not any(s.get(k) for k in ('Paused','Restarting','OOMKilled')) and s.get('Health',{}).get('Status')=='healthy','PREVIEW_RESOURCE_RUNNER_UNHEALTHY')
 need(re.fullmatch('[a-f0-9]{64}',row['Id']) and re.fullmatch('sha256:[a-f0-9]{64}',row['Image']),'PREVIEW_RESOURCE_RUNNER_IDENTITY')
 return [row['Id'],row['Image'],s['StartedAt'],row['RestartCount']]

def memory(raw):
 out={}
 for line in raw.splitlines():
  m=re.fullmatch(r'(MemTotal|MemAvailable):\s+([0-9]+) kB',line)
  if m:need(m[1] not in out,'PREVIEW_RESOURCE_MEMINFO');out[m[1]]=int(m[2])//1024
 need(set(out)=={'MemTotal','MemAvailable'} and 0<out['MemAvailable']<=out['MemTotal'],'PREVIEW_RESOURCE_MEMINFO')
 return {'totalMiB':out['MemTotal'],'availableMiB':out['MemAvailable']}

def ids(d):
 values=output(d+['container','ls','--no-trunc','--quiet']).splitlines();need(len(values)<=512 and len(set(values))==len(values) and all(re.fullmatch('[a-f0-9]{64}',x) for x in values),'PREVIEW_RESOURCE_INVENTORY');return sorted(values)

def allocations(d,items):
 mem=cpu=unknown_mem=unknown_cpu=preview=0
 for item in items:
  row=inspect(d,'container',item);need(row['Id']==item and row['State']['Running'] is True,'PREVIEW_RESOURCE_INVENTORY_CHANGED')
  h=row['HostConfig'];m=h.get('Memory',0);n=h.get('NanoCpus',0);q=h.get('CpuQuota',0);period=h.get('CpuPeriod',0)
  need(all(type(x) is int and x>=0 for x in (m,n,period)) and type(q) is int,'PREVIEW_RESOURCE_LIMITS')
  if m:mem+=(m+1048575)//1048576
  else:unknown_mem+=1
  if n:cpu+=(n+999999)//1000000
  elif q>0:cpu+=(q*1000+(period or 100000)-1)//(period or 100000)
  else:unknown_cpu+=1
  if (row['Config'].get('Labels') or {}).get('com.zoeskoul.runner.purpose')=='tanstack-start-preview':preview+=1
 return {'running':len(items),'previewLabelCount':preview,'memoryLimitMiB':mem,'cpuLimitMillis':cpu,'withoutMemoryLimit':unknown_mem,'withoutCpuLimit':unknown_cpu}

def resolve_image(row,ref):
 image=inspect(ROOT,'image',row['Image'])
 need(image['Id']==row['Image'],'PREVIEW_RESOURCE_IMAGE_PIN')
 refs=sorted(set(r for r in (image.get('RepoDigests') or []) if isinstance(r,str) and re.fullmatch(REF,r)))
 if ref=='current':
  configured=row['Config'].get('Image')
  ref=configured if configured in refs else refs[0] if len(refs)==1 else None
 need(ref in refs,'PREVIEW_RESOURCE_IMAGE_PIN')
 return ref

def main(host,ref):
 need(os.geteuid()==0 and socket.gethostname()==host and (ref=='current' or re.fullmatch(REF,ref)),'PREVIEW_RESOURCE_HOST_SCOPE')
 row=inspect(ROOT,'container',NAME);before=identity(row);ref=resolve_image(row,ref)
 settings=policy(row);domain=preview_domain(row);p=pwd.getpwnam('zoebuild-exec');need(p.pw_uid>0,'PREVIEW_RESOURCE_EXECUTOR_UID')
 sock=P('/run/user')/str(p.pw_uid)/'docker.sock';st=sock.lstat();need(stat.S_ISSOCK(st.st_mode) and st.st_uid==p.pw_uid,'PREVIEW_RESOURCE_EXECUTOR_SOCKET')
 executor=['/usr/sbin/runuser','-u',p.pw_name,'--','env','-u','DOCKER_HOST','-u','DOCKER_CONTEXT','XDG_RUNTIME_DIR=/run/user/'+str(p.pw_uid),'/usr/bin/docker','--host','unix://'+str(sock)]
 sec=json.loads(output(executor+['info','--format','{{json .SecurityOptions}}']));need(any(x.split(',')[0]=='name=rootless' for x in sec),'PREVIEW_RESOURCE_EXECUTOR_NOT_ROOTLESS')
 root=ids(ROOT);children=ids(executor);root_summary=allocations(ROOT,root);child_summary=allocations(executor,children)
 diskpath=P(output(executor+['info','--format','{{.DockerRootDir}}']));need(diskpath.is_absolute() and diskpath.is_dir(),'PREVIEW_RESOURCE_STORAGE')
 fs=os.statvfs(diskpath);host_memory=memory(P('/proc/meminfo').read_text());cpu=len(os.sched_getaffinity(0));need(cpu>0,'PREVIEW_RESOURCE_CPU')
 after=inspect(ROOT,'container',NAME);need(identity(after)==before and policy(after)==settings and preview_domain(after)==domain and ids(ROOT)==root and ids(executor)==children,'PREVIEW_RESOURCE_SAMPLE_CHANGED')
 report={'runnerImage':ref,'runnerPreviewDomain':domain,'host':{**host_memory,'logicalCpuCount':cpu,'loadAverage1m':round(os.getloadavg()[0],2)},'rootfulRunningLimits':root_summary,'executorRunningLimits':child_summary,'executorFilesystem':{'availableMiB':fs.f_bavail*fs.f_frsize//1048576,'availableInodes':fs.f_favail},'configuredPolicy':settings,'effectivePerActorLimit':settings['RUNNER_MAX_CONCURRENT_PER_ACTOR'] or settings['MAX_ACTIVE_SESSIONS_PER_USER'] or 4,'budgetApproved':False,'activationAuthorized':False}
 print('PREVIEW_RESOURCE_EVIDENCE='+json.dumps(report,sort_keys=True),flush=True)
 print('PREVIEW_RESOURCE_PREFLIGHT=PASS NO_PRODUCTION_MUTATIONS=YES',flush=True)

if __name__=='__main__':
 try:main(*sys.argv[1:])
 except Exception as e:
  print('PREVIEW_RESOURCE_PREFLIGHT_BLOCKED='+ (str(e) if isinstance(e,RuntimeError) and re.fullmatch(r'PREVIEW_RESOURCE_[A-Z_]+',str(e)) else type(e).__name__),file=sys.stderr,flush=True);sys.exit(1)
'''

def preflight(ref):
 engine.require(ref=='current' or re.fullmatch(r'ghcr.io/jhector1/zoeskoul-runner@sha256:[a-f0-9]{64}',ref),'PREVIEW_RESOURCE_IMAGE_PIN')
 m=engine.manifest(engine.HERE/'release-v1.json')
 args=[REMOTE,m['HOSTS']['infra'][1],ref]
 cmd='sudo /usr/bin/python3 -I -B -c '+' '.join(shlex.quote(x) for x in args)
 engine.ssh(m,'infra',cmd)

def selftest():
 from unittest.mock import patch
 env={'__name__':'fixture'};exec(compile(REMOTE,'preview-resource','exec'),env)
 row={'Config':{'Env':['RUNNER_EXECUTION_POOL=zoebuild','RUNNER_MAX_CONCURRENT_GLOBAL=3','DATABASE_URL=private-value']}}
 settings=env['policy'](row);assert settings['RUNNER_MAX_CONCURRENT_GLOBAL']==3 and settings['RUNNER_PREVIEW_BUDGET_MEMORY_MIB'] is None and 'private-value' not in json.dumps(settings)
 assert env['preview_domain'](row)=='missing'
 for value,want in [('pages.dev','pages.dev'),('fly.dev','fly.dev'),('private-value','other')]:
  sample={'Config':{'Env':['ZOEBUILD_APPLICATION_PREVIEW_DOMAIN='+value]}}
  assert env['preview_domain'](sample)==want
 try:env['preview_domain']({'Config':{'Env':['ZOEBUILD_APPLICATION_PREVIEW_DOMAIN=pages.dev','ZOEBUILD_APPLICATION_PREVIEW_DOMAIN=fly.dev']}})
 except RuntimeError:pass
 else:raise AssertionError('duplicate preview domain accepted')
 row['Config']['Env'].append('RUNNER_MAX_CONCURRENT_GLOBAL=4')
 try:env['policy'](row)
 except RuntimeError:pass
 else:raise AssertionError('duplicate env accepted')
 assert env['memory']('MemTotal: 8192000 kB\nMemAvailable: 4096000 kB\n')=={'totalMiB':8000,'availableMiB':4000}
 item='a'*64;runtime={'Id':item,'State':{'Running':True},'HostConfig':{'Memory':1048577,'CpuQuota':50000,'CpuPeriod':100000},'Config':{'Labels':{'com.zoeskoul.runner.purpose':'tanstack-start-preview','owner':'private-value'}}}
 env['inspect']=lambda *_:runtime
 summary=env['allocations']([], [item]);assert summary=={'running':1,'previewLabelCount':1,'memoryLimitMiB':2,'cpuLimitMillis':500,'withoutMemoryLimit':0,'withoutCpuLimit':0}
 runtime['HostConfig']={};summary=env['allocations']([], [item]);assert summary['withoutMemoryLimit']==summary['withoutCpuLimit']==1
 ref='ghcr.io/jhector1/zoeskoul-runner@sha256:'+'b'*64
 with patch.object(engine,'ssh') as ssh:
  preflight(ref);args=ssh.call_args.args;assert args[1]=='infra';tokens=shlex.split(args[2]);assert tokens[:5]==['sudo','/usr/bin/python3','-I','-B','-c'] and tokens[-1]==ref;compile(tokens[5],'remote-preflight','exec')
  preflight('current');assert shlex.split(ssh.call_args.args[2])[-1]=='current'
  try:preflight('latest')
  except RuntimeError:pass
  else:raise AssertionError('unpinned image accepted')
  assert ssh.call_count==2
 # Discover exclusively from the live container's exact local image identity.
 other='ghcr.io/jhector1/zoeskoul-runner@sha256:'+'c'*64
 live={'Image':'sha256:'+'d'*64,'Config':{'Image':ref}}
 local={'Id':live['Image'],'RepoDigests':[ref,other,'other/image@sha256:'+'d'*64]}
 env['inspect']=lambda d,kind,value:local
 assert env['resolve_image'](live,'current')==ref
 assert env['resolve_image'](live,other)==other
 live['Config']['Image']='mutable:tag'
 try:env['resolve_image'](live,'current')
 except RuntimeError:pass
 else:raise AssertionError('ambiguous current image accepted')
 local['RepoDigests']=[ref]
 assert env['resolve_image'](live,'current')==ref
 try:env['resolve_image'](live,other)
 except RuntimeError:pass
 else:raise AssertionError('other image accepted')
 local['Id']='sha256:'+'e'*64
 try:env['resolve_image'](live,'current')
 except RuntimeError:pass
 else:raise AssertionError('wrong image identity accepted')
 print('PREVIEW_RESOURCE_SELF_TEST=PASS (redacted policy, host memory, limits, unknown caps, exact image, canonical read-only dispatch; no host access)')

if __name__=='__main__':
 p=argparse.ArgumentParser(description=__doc__);p.add_argument('action',choices=('preflight','self-test'));p.add_argument('--runner-image');a=p.parse_args()
 if a.action=='self-test':
  engine.require(a.runner_image is None,'PREVIEW_RESOURCE_SELF_TEST_SCOPE');selftest()
 else:
  engine.require(a.runner_image is not None,'PREVIEW_RESOURCE_IMAGE_PIN');preflight(a.runner_image)
