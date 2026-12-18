"""Operator-only cancellation or explicitly scoped project-preview drain.

Use existing authenticated Runner cancel or temporary drain/release endpoints; never delete a project,
alter grants, remove a Docker container directly, or stop another project.
"""
import argparse, json, re, shlex, subprocess
import deploy as engine

REMOTE = r'''
import datetime, fcntl, hashlib, json, os, re, socket, stat, subprocess, sys
D=['/usr/bin/docker','--host','unix:///var/run/docker.sock']
WEB='zoebuild-web-zoebuild-1'
PG='zoeskoul-postgres17'
ID=r'[a-zA-Z0-9_-]{5,31}'
TITLE=r'[A-Za-z0-9 ._-]{1,100}'
REF=r'ghcr.io/jhector1/zoeskoul-zoebuild@sha256:[a-f0-9]{64}'
PREVIEW=r'preview_[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}'
START=r'20[0-9]{2}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]{1,9})?Z'
NODE=r"""
const fs=require('node:fs');
(async()=>{
 const p=JSON.parse(fs.readFileSync(0,'utf8'));
 if(!/^u:[a-f0-9]{64}$/.test(p.actor))throw Error('scope');
 const scoped=Object.keys(p).sort().join(',')==='actor,project'&&/^[A-Za-z0-9_-]{5,31}$/.test(p.project);
 if(!scoped&&(Object.keys(p).sort().join(',')!=='actor,preview'||!/^preview_[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(p.preview)))throw Error('scope');
 const base=(process.env.RUNNER_BASE_URL||'').trim().replace(/\/+$/,'');
 const secret=(process.env.RUNNER_SHARED_SECRET||'').trim();
 const edge=(process.env.RUNNER_EDGE_SECRET||'').trim();
 if(!/^https?:\/\//i.test(base)||!secret)throw Error('transport');
 const post=async(path,data)=>{
   const result=await fetch(base+path,{
     method:'POST',redirect:'error',signal:AbortSignal.timeout(90000),
     headers:{'content-type':'application/json','x-runner-secret':secret,'x-actor-key':p.actor,...(edge?{'x-runner-edge-secret':edge}:{})},
     body:JSON.stringify(data)
   });
   return {status:result.status,body:await result.json()};
 };
 if(scoped){
   const d=await post('/build/previews/project/drain',{buildProjectId:p.project});
   if(d.status!==200||d.body.ok!==true||!/^drain_[a-f0-9-]{36}$/.test(d.body.drainId)||!Number.isSafeInteger(d.body.stoppedCount)||d.body.stoppedCount<0)throw Error('drain');
   try{
     const r=await post('/build/previews/project/release',{buildProjectId:p.project,drainId:d.body.drainId});
     if(r.status!==200||r.body.ok!==true)throw Error('release');
   }catch{console.log('DRAIN_RELEASE_UNCONFIRMED');return;}
   console.log(d.body.stoppedCount===0?'ALREADY_ABSENT':'STOPPED');
   return;
 }
 const result=await post('/build/previews/'+encodeURIComponent(p.preview)+'/cancel',{});
 if(result.status===200&&result.body.ok===true)console.log('STOPPED');
 else if(result.status===404&&result.body.ok===false&&result.body.error==='Preview not found.')console.log('ALREADY_ABSENT');
 else throw Error('cancel');
})().catch(()=>{console.log('UNCONFIRMED');process.exitCode=1});
"""
def need(ok,code):
    if not ok:raise RuntimeError(code)
def validate(project,reference,title,version,started,ref):
    need(re.fullmatch(ID,project) and re.fullmatch(ID,reference) and project!=reference,'PREVIEW_STOP_PROJECT_SCOPE')
    need(re.fullmatch(TITLE,title) and isinstance(version,str) and re.fullmatch('[1-9][0-9]{0,8}',version),'PREVIEW_STOP_SAVED_SCOPE')
    need(re.fullmatch(START,started) and re.fullmatch(REF,ref),'PREVIEW_STOP_RELEASE_SCOPE')
    datetime.datetime.fromisoformat(started.replace('Z','+00:00'))
def output(args,data=None,timeout=35):
    r=subprocess.run(args,input=data,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,timeout=timeout)
    need(r.returncode==0,'PREVIEW_STOP_COMMAND_UNCONFIRMED')
    return r.stdout
def inspect(kind,key):
    rows=json.loads(output(D+[kind,'inspect',key]))
    need(type(rows) is list and len(rows)==1,'PREVIEW_STOP_INSPECT')
    return rows[0]
def live(ref):
    row=inspect('container',WEB);image=inspect('image',ref)
    need(row.get('Name')=='/'+WEB and row['State']['Running'] is True and row['State']['Health']['Status']=='healthy' and not row['State'].get('Restarting'),'PREVIEW_STOP_WEB_HEALTH')
    need(row['Image']==image['Id'] and ref in image.get('RepoDigests',[]),'PREVIEW_STOP_WEB_IMAGE')
    return row['Id'],row['State']['StartedAt'],row['RestartCount']
def evidence(project,reference,title,version,started,project_drain=False):
    # All interpolated fields have been restricted to fixed SQL-safe alphabets.
    sql=f"""BEGIN READ ONLY;
    SET LOCAL statement_timeout='8s'; SET LOCAL lock_timeout='2s';
    SELECT json_build_object('owner',c."ownerId",'previews',(
      SELECT COALESCE(json_agg(DISTINCT g."previewId"),'[]'::json)
      FROM "BuildDevelopmentPreviewReadGrant" g
      WHERE g."buildProjectId"=p.id AND g."userId"=c."ownerId"
        AND g."sourceVersionFloor"={version}
        AND g."createdAt">=TIMESTAMPTZ '{started}'-interval '30 seconds'
    ))
    FROM "BuildProject" p JOIN "CodeProject" c ON c.id=p."codeProjectId"
    JOIN "BuildProject" r ON r.id='{reference}'
    JOIN "CodeProject" rc ON rc.id=r."codeProjectId"
    WHERE p.id='{project}' AND c.title='{title}' AND c."currentVersion"={version}
      AND c."archivedAt" IS NULL AND c."ownerId"=rc."ownerId"
      AND NOT EXISTS (SELECT 1 FROM "BuildRun" b WHERE b."buildProjectId"=p.id AND b.status IN ('queued','running'))
      AND NOT EXISTS (SELECT 1 FROM "BuildHostedActivation" h WHERE h."buildProjectId"=p.id AND h."deploymentId" IS NOT NULL);
    COMMIT;"""
    raw=output(D+['exec','-u','postgres',PG,'psql','-X','-w','-Atq','-v','ON_ERROR_STOP=1','-d','zoeskoul','-c',sql])
    need(bool(raw.strip()),'PREVIEW_STOP_PROJECT_OWNER_OR_REVISION_DRIFT')
    v=json.loads(raw)
    need(type(v) is dict and set(v)=={'owner','previews'} and isinstance(v['owner'],str) and bool(v['owner'].strip()) and type(v['previews']) is list,'PREVIEW_STOP_GRANT_SCHEMA')
    if project_drain:
        return {'actor':'u:'+hashlib.sha256(v['owner'].strip().encode()).hexdigest(),'project':project}
    need(len(v['previews'])==1 and isinstance(v['previews'][0],str) and re.fullmatch(PREVIEW,v['previews'][0]),'PREVIEW_STOP_EXACT_GRANT_REQUIRED')
    return {'actor':'u:'+hashlib.sha256(v['owner'].strip().encode()).hexdigest(),'preview':v['previews'][0]}
def main(host,project,reference,title,version,started,ref,mode):
    validate(project,reference,title,version,started,ref)
    need(os.geteuid()==0 and socket.gethostname()==host and mode in ('review','stop','review-project','stop-project'),'PREVIEW_STOP_HOST_SCOPE')
    path='/var/lib/zoebuild-deploy/deployment.lock'
    fd=os.open(path,os.O_RDWR|os.O_NOFOLLOW)
    try:
        st=os.fstat(fd);need(stat.S_ISREG(st.st_mode) and st.st_uid==0 and not st.st_mode&0o077,'PREVIEW_STOP_LOCK_SCOPE')
        fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
        before=live(ref)
        project_drain=mode.endswith('-project')
        target=evidence(project,reference,title,version,started,project_drain)
        print('PREVIEW_STOP_REVIEW=PASS '+('EXACT_PROJECT_OWNER=YES TEMPORARY_DRAIN=YES' if project_drain else 'EXACT_PROJECT_OWNER_AND_GRANT=YES'),flush=True)
        if mode.startswith('review'):return
        need(live(ref)==before and evidence(project,reference,title,version,started,project_drain)==target,'PREVIEW_STOP_LIVE_DRIFT')
        result=output(D+['exec','-i',before[0],'node','-e',NODE],json.dumps(target).encode(),timeout=200).decode().strip()
        need(result!='DRAIN_RELEASE_UNCONFIRMED','PREVIEW_STOP_DRAIN_RELEASE_UNCONFIRMED')
        need(result in ('STOPPED','ALREADY_ABSENT'),'PREVIEW_STOP_RESULT_UNCONFIRMED')
        print('PREVIEW_STOP_RESULT='+result+' NO_PROJECT_DELETION=YES NO_DATABASE_MUTATIONS=YES'+(' TEMPORARY_DRAIN_RELEASED=YES' if project_drain else ''),flush=True)
    finally:os.close(fd)
if __name__=='__main__':
    try:main(*sys.argv[1:])
    except (RuntimeError,ValueError,OSError,KeyError,TypeError,subprocess.SubprocessError) as e:
        code=str(e) if isinstance(e,RuntimeError) and re.fullmatch('PREVIEW_STOP_[A-Z_]+',str(e)) else type(e).__name__
        print('PREVIEW_STOP_BLOCKED='+code,file=sys.stderr,flush=True);sys.exit(1)
'''

def dispatch(a):
    m=engine.manifest(engine.HERE/'release-v1.json')
    args=[REMOTE,m['HOSTS']['web'][1],a.project_id,a.reference_project,a.expected_title,str(a.source_version),a.started_at,a.app_image,('stop' if a.confirm_stop_preview else 'review')+('-project' if a.project_drain else '')]
    cmd='sudo /usr/bin/python3 -I -B -c '+' '.join(shlex.quote(x) for x in args)
    engine.ssh(m,'web',cmd)

def selftest():
    from unittest.mock import patch
    ns={'__name__':'fixture'};exec(compile(REMOTE,'preview-project-stop','exec'),ns)
    args=['cmxsle2sy00010jlgb2y6a2v3','cmxlr374k00011apbcrtk9d5c','Recovery Smoke Test','1','2026-12-18T06:41:57.197983544Z','ghcr.io/jhector1/zoeskoul-zoebuild@sha256:'+'a'*64]
    ns['validate'](*args)
    for index,value in ((0,args[1]),(2,"wrong'"),(3,'0'),(4,'invalid'),(5,'latest')):
        bad=args.copy();bad[index]=value
        try:ns['validate'](*bad)
        except (RuntimeError,ValueError):pass
        else:raise AssertionError('invalid scope accepted')
    fixture={'owner':'user-test','previews':['preview_aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee']}
    with patch.dict(ns,{'output':lambda *a,**kw:json.dumps(fixture).encode()}):
        got=ns['evidence'](*args[:5]);assert got['actor'].startswith('u:') and got['preview']==fixture['previews'][0]
        fixture['previews'].append('preview_aaaaaaaa-bbbb-cccc-dddd-ffffffffffff')
        try:ns['evidence'](*args[:5])
        except RuntimeError as e:assert str(e)=='PREVIEW_STOP_EXACT_GRANT_REQUIRED'
        else:raise AssertionError('ambiguous grant accepted')
        assert ns['evidence'](*args[:5],True)=={'actor':got['actor'],'project':args[0]}
        fixture['previews'].clear()
        assert ns['evidence'](*args[:5],True)=={'actor':got['actor'],'project':args[0]}
        try:ns['evidence'](*args[:5])
        except RuntimeError as e:assert str(e)=='PREVIEW_STOP_EXACT_GRANT_REQUIRED'
        else:raise AssertionError('missing grant accepted')
    print('PREVIEW_PROJECT_STOP_SELF_TEST=PASS NO_HOST_ACCESS=YES')

if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('--self-test',action='store_true');p.add_argument('--project-id');p.add_argument('--reference-project');p.add_argument('--expected-title');p.add_argument('--source-version',type=int);p.add_argument('--started-at');p.add_argument('--app-image');p.add_argument('--confirm-stop-preview',action='store_true');p.add_argument('--project-drain',action='store_true');a=p.parse_args()
    fields=(a.project_id,a.reference_project,a.expected_title,a.source_version,a.started_at,a.app_image)
    if a.self_test:
        engine.require(all(x is None for x in fields) and not a.confirm_stop_preview and not a.project_drain,'PREVIEW_STOP_SELF_TEST_SCOPE');selftest()
    else:
        engine.require(all(x is not None for x in fields),'PREVIEW_STOP_EXPLICIT_SCOPE')
        dispatch(a)
