"""Prior routine continuity export and exact reviewed historical reconciliation."""
import base64
import copy
import hashlib
import io
import json
import os
from pathlib import Path
import re
import socket
import stat
import subprocess
import sys
import zipfile

BASE=Path('/var/lib/zoebuild-deploy')
HEX=re.compile('[a-f0-9]{64}')
APP_NAMES=('zoebuild-web-zoebuild-1','zoebuild-web-zoebuild-generation-worker-1','zoebuild-web-zoebuild-private-authority-1')
TERMINAL={'passed','opened','rolled-back','aborted-before-maintenance','drain-aborted'}


def need(ok,code):
    if not ok:raise RuntimeError(code)


def canonical(value):
    return json.dumps(value,sort_keys=True,separators=(',',':')).encode()


def digest(data):
    return hashlib.sha256(data).hexdigest()


def safe(path,directory=False):
    s=path.lstat()
    need(s.st_uid==0 and not s.st_mode&0o077 and (stat.S_ISDIR(s.st_mode) if directory else stat.S_ISREG(s.st_mode) and s.st_nlink==1),'RETAINED_POLICY_UNSAFE_PATH')
    return s


def read(path,limit=2097152):
    s=safe(path);need(0<s.st_size<=limit,'RETAINED_POLICY_FILE_SIZE')
    raw=path.read_bytes();t=path.lstat()
    need(len(raw)==s.st_size and (s.st_dev,s.st_ino,s.st_mode,s.st_uid,s.st_size,s.st_mtime_ns,s.st_ctime_ns)==(t.st_dev,t.st_ino,t.st_mode,t.st_uid,t.st_size,t.st_mtime_ns,t.st_ctime_ns),'RETAINED_POLICY_FILE_DRIFT')
    return raw


def live_apps():
    # Only read IDs and images. Never print or export container environment.
    rows=json.loads(subprocess.check_output(['/usr/bin/docker','--host','unix:///var/run/docker.sock','container','inspect',*APP_NAMES],stdin=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=30))
    need(len(rows)==len(APP_NAMES),'RETAINED_POLICY_APP_COUNT')
    result={}
    for name,row in zip(APP_NAMES,rows):
        need(row['Name']=='/'+name and row['State']['Running'] is True and row['State'].get('Health',{}).get('Status')=='healthy' and HEX.fullmatch(row['Id']),'RETAINED_POLICY_APP_IDENTITY')
        result[name]=(row['Id'],row['Config']['Image'])
    return result


def verified_binding(root,role,manifest_sha,revision,image,journal):
    safe(root,True)
    value=json.loads(read(root/'routine.json'))
    need(set(value)=={'schema','scope','manifest','release','prepared','tool_sha256','role','mutation_authorized'} and value['schema']==1 and value['role']==role and value['mutation_authorized'] is False,'RETAINED_POLICY_BINDING')
    cfg=value['release'];scope=value['scope'];pins=value['prepared'];tool=value['tool_sha256']
    need(cfg.get('release')==revision and cfg.get('app')==image and digest(canonical(value['manifest']))==manifest_sha and set(pins)=={'web','infra'} and all(HEX.fullmatch(x) for x in [*pins.values(),tool]),'RETAINED_POLICY_RELEASE_BINDING')
    ident={'kind':'routine-update-v1','manifest_sha256':manifest_sha,'release':cfg,'prepared':pins,'tool_sha256':tool}
    want={'schema':1,'run_id':digest(canonical(ident)),'manifest_sha256':manifest_sha,'web_plan':pins['web'],'infra_plan':pins['infra']}
    need(want==scope==journal['scope'] and scope['run_id']==root.name and journal['role']==role and journal['schema']==1,'RETAINED_POLICY_JOURNAL_SCOPE')
    policy=cfg.get('runtime_policy');need(isinstance(policy,dict) and isinstance(policy.get('hosted_renewal'),dict),'RETAINED_POLICY_REQUIRED')
    code=root/('routine-code-'+tool);safe(code,True)
    raw=read(code/'package.zip');need(digest(raw)==tool,'RETAINED_POLICY_PACKAGE_PIN')
    with zipfile.ZipFile(io.BytesIO(raw)) as z:
        need(z.namelist().count('hosting.tar.gz')==1 and z.getinfo('hosting.tar.gz').file_size<=524288,'RETAINED_POLICY_BUNDLE_SCOPE')
        bundle=z.read('hosting.tar.gz')
    need(digest(bundle)==policy['hosted_renewal']['bundle_sha256'],'RETAINED_POLICY_BUNDLE_PIN')
    return {'scope':scope,'policy':policy,'bundle_sha256':digest(bundle)},bundle


# Exact, operator-reviewed historical incident. Do not generalize these pins
# into a rule that considers arbitrary failed deployments to be terminal.
RECOVERED_REV='735ef93ded60cde9789dab035fd8f2897ded9802'
RECOVERED_APP='ghcr.io/jhector1/zoeskoul-zoebuild@sha256:6f8da9e009ae79c6a54c6e88f91e24395794bc65f68485c6a4b38255519798ca'
RECOVERED_SIGNER='ghcr.io/jhector1/zoeskoul-zoebuild-ingress-signer@sha256:0cb719e9bd075a4d3f11c58f0548ea14ce44508f15d891748a47d5f851fc117f'
RECOVERED_RUNNER='ghcr.io/jhector1/zoeskoul-runner@sha256:2bae5665e86a990edd24a2b0c2e03c88ae65e9034a5a8787d803fcc7be63b9a8'
# Only the reviewed V15.4 signer-only retirement can extend this one-time
# incident proof. The paired historical policy and original receipt stay intact.
RECOVERED_SIGNER_NAME='zoebuild-web-zoebuild-ingress-signer-1'
RECOVERED_SUCCESSOR_REV='857ec6714edef2d490ab3d2b6fbc8fb22cb52879'
RECOVERED_SUCCESSOR_SIGNER='ghcr.io/jhector1/zoeskoul-zoebuild-ingress-signer@sha256:b4e06dc42ebad213c26222ed56295077be153559b4279b576fa60913546ee7ae'
SUPERSEDED_RUN='e851ea063b7c57e458b12380c7cf9f8c88917636b7229f7383d0b364ee8236d3'
SUPERSEDED_REV='b425165e9400eda3914e1d73a308a0a2a7b1bb0c'
SUPERSEDED_TOOL='734824cd18342c6aa27cbcc553f197dd9b621aac6f4cacaff89c0b244bf4b026'
HISTORICAL_RUN='49a48aa7bb5aef1bec5327dc8788274e8e6024ac440cc096a7b9f41f07331870'
HISTORICAL_REV='5dd9e63ca9029ba8239108305796a7c677faa2ba'
HISTORICAL_TOOL='1abd3578cf717ba615e020161770021fcfd709115593255c0a371d7828b06e9b'
HISTORICAL_POLICY='6fe8bccc6b577021a2174f91a449e36f45ebe8abd591102e41aca28d9587b030'
HISTORICAL_BUNDLE='60f2c8c548f47460d8691da681bf8bf0d0452d02548203f2493f5767215a77c5'
MANIFEST_PIN='ae759c88dea45c11060e767dce6b74ab53359f9811d543b782d00263074773c5'
MANUAL_BASE=Path('/var/lib/zoebuild-manual')
MANUAL_PINS={'web':('web-accepted','9d5818e1579b1b44f1f5aed57f1362421a5367ad3d24b098dbd2cb251fa8e520'), 'infra':('infra-open','1716ae4d33831963932644c5fecdf59717bbf75a905d3176e1738b089fb20df9')}
SUPERSEDED_PINS={'web':('blocked','3437ea0bbcb7268637601007139a2726b5a7accf744e7c652e922c6e7ddce65b'), 'infra':('fenced','1dab1c29628779e94df1c9927cb7a67d0493d443406c44b8414d0e057bbcf047')}
HISTORICAL_PINS={'web':('passed','5b30e88a3a4c469995f7139596c22a906200f952986c9c3df99876000cbaf25a'), 'infra':('opened','ab1a3f9c9a072fbbc14f2f6e49e06d346c8c10bb6f2ed5d9550fde39b2bd99ba')}
RECOVERY_FILE='routine-reconciliation.json'
RECOVERED_NAMES={'web':{**dict.fromkeys(APP_NAMES,RECOVERED_APP),'zoebuild-web-zoebuild-ingress-signer-1':RECOVERED_SIGNER}, 'infra':{'zoebuild-runner-runner-1':RECOVERED_RUNNER}}


def manual_journal(role):
    path=MANUAL_BASE/RECOVERED_REV/(role+'-journal.json')
    for p in (MANUAL_BASE,path.parent):
        s=p.lstat();need(stat.S_ISDIR(s.st_mode) and s.st_uid==0 and not s.st_mode&0o022 and p.resolve()==p,'RECONCILIATION_MANUAL_DIRECTORY')
    s=path.lstat();need(stat.S_ISREG(s.st_mode) and s.st_uid==0 and s.st_nlink==1 and not s.st_mode&0o022 and 0<s.st_size<=8388608 and path.resolve()==path,'RECONCILIATION_MANUAL_FILE')
    raw=path.read_bytes();t=path.lstat();need(len(raw)==s.st_size and (s.st_dev,s.st_ino,s.st_mode,s.st_uid,s.st_size,s.st_mtime_ns,s.st_ctime_ns)==(t.st_dev,t.st_ino,t.st_mode,t.st_uid,t.st_size,t.st_mtime_ns,t.st_ctime_ns),'RECONCILIATION_MANUAL_DRIFT')
    status,pin=MANUAL_PINS[role];need(digest(raw)==pin,'RECONCILIATION_MANUAL_PIN')
    v=json.loads(raw);need(v.get('role')==role and v.get('release')==RECOVERED_REV and v.get('status')==status,'RECONCILIATION_MANUAL_SCOPE')
    return v


def pinned_history(base,role,run,rev,tool,pins):
    root=base/'runs'/run;safe(root,True)
    raw=read(root/'routine-journal.json',8388608);j=json.loads(raw);status,pin=pins[role]
    need(digest(raw)==pin and j['status']==status and j['role']==role and j['scope']['run_id']==run,'RECONCILIATION_HISTORICAL_JOURNAL')
    cfg=json.loads(read(root/'routine.json'));need(cfg['tool_sha256']==tool and cfg['manifest']['HOSTS'][role][1]==socket.gethostname(),'RECONCILIATION_HISTORICAL_HOST')
    result,bundle=verified_binding(root,role,MANIFEST_PIN,rev,cfg['release']['app'],j)
    return j,result,bundle


def static_reconciliation(base,role):
    need(role in MANUAL_PINS,'RECONCILIATION_ROLE');safe(base,True);safe(base/'runs',True)
    old,_,_=pinned_history(base,role,SUPERSEDED_RUN,SUPERSEDED_REV,SUPERSEDED_TOOL,SUPERSEDED_PINS)
    need(not old.get('containers') and not old.get('checkpoint') and not old.get('renewal_handoff') and (role!='web' or old.get('error')=='ROUTINE_DATABASE_ACTIVATION_RECOVERY_REQUIRED'),'RECONCILIATION_OLD_MUTATION_SCOPE')
    hist,policy,bundle=pinned_history(base,role,HISTORICAL_RUN,HISTORICAL_REV,HISTORICAL_TOOL,HISTORICAL_PINS)
    need(digest(canonical(policy['policy']))==HISTORICAL_POLICY and digest(bundle)==HISTORICAL_BUNDLE and policy['policy']['hosted_renewal']['paired_domains'] is True,'RECONCILIATION_POLICY_PIN')
    need(any(e['event']==('technical-health-passed' if role=='web' else 'retained-hosting-preserved') for e in hist['events']),'RECONCILIATION_HISTORICAL_ACCEPTANCE')
    manual=manual_journal(role)
    return manual,policy,bundle


def assert_old_inactive():
    raw=subprocess.check_output(['/usr/bin/systemctl','list-units','--all','--plain','--no-legend','--no-pager','zoebuild-routine-*-*-'+SUPERSEDED_RUN[:32]+'.service'],text=True,timeout=15)
    for row in raw.splitlines():
        parts=row.split();need(len(parts)>=4 and parts[0].endswith(SUPERSEDED_RUN[:32]+'.service') and parts[2] in ('inactive','failed'),'RECONCILIATION_OLD_UNIT_ACTIVE')


# The reviewed V18 renderer activation superseded only the Runner Compose
# configuration after the accepted V15.3 journal. Do not accept arbitrary drift.
RENDERER_V18_KEY='ZOEBUILD_THUMBNAIL_RENDERER_IMAGE_ID'
RENDERER_V18_ID='sha256:fa8c8735de40e3b86f6ae88e552fb021931cda790ebc59fa660c571c084a6f3a'
RENDERER_V18_OVERLAY_SHA='f872241e98735226aaa2b5812a28b9309878caff5c026e9fdafbbcc592b07372'
RENDERER_V18_BEFORE='ec5c281295497b2d41480536302194d2eafa9b3b0ad14de5b754060a2538e665'
RENDERER_V18_AFTER='4dc9e90c3e252d7ccffc46b6350525941dc6fbc4b32572dd0eff5fda9be7c99a'


def renderer_v18_config(e,row):
    cfg=row['Config'];labels=cfg['Labels']
    need(e['candidate_hash']==RENDERER_V18_BEFORE and labels.get('com.docker.compose.config-hash')==RENDERER_V18_AFTER,'RECONCILIATION_LIVE_IMAGE_OR_CONFIG')
    path=MANUAL_BASE/RECOVERED_REV/'renderer-v18.json'
    # The manual journal and its parent directories have already been pinned.
    # This separate overlay must also be a root-owned immutable evidence input.
    st=path.lstat();need(stat.S_ISREG(st.st_mode) and st.st_uid==0 and st.st_nlink==1 and not st.st_mode&0o022 and path.resolve()==path and 0<st.st_size<=4096,'RECONCILIATION_RENDERER_OVERLAY_PATH')
    raw=path.read_bytes();after=path.lstat()
    need((st.st_dev,st.st_ino,st.st_mode,st.st_uid,st.st_size,st.st_mtime_ns,st.st_ctime_ns)==(after.st_dev,after.st_ino,after.st_mode,after.st_uid,after.st_size,after.st_mtime_ns,after.st_ctime_ns) and len(raw)==st.st_size and digest(raw)==RENDERER_V18_OVERLAY_SHA and json.loads(raw)=={'services':{'runner':{'environment':{RENDERER_V18_KEY:RENDERER_V18_ID}}}},'RECONCILIATION_RENDERER_OVERLAY_PIN')
    wd=e['wd'];need(Path(wd).is_absolute() and Path(wd).is_dir() and labels.get('com.docker.compose.project.working_dir')==wd and e['project']=='zoebuild-runner'==labels.get('com.docker.compose.project') and e['service']=='runner'==labels.get('com.docker.compose.service'),'RECONCILIATION_RENDERER_COMPOSE_SCOPE')
    def paths(key):
        return [str((Path(wd)/p).resolve()) for p in labels.get(key,'').split(',') if p.strip() and p!='<no value>']
    files=paths('com.docker.compose.project.config_files');envfiles=paths('com.docker.compose.project.environment_file')
    need(len(files)>1 and files[-1]==str(path) and files.count(str(path))==1 and envfiles==e['envfiles'] and all(Path(p).is_file() for p in files+envfiles),'RECONCILIATION_RENDERER_COMPOSE_INPUTS')
    env=dict(os.environ,COMPOSE_PROFILES='*',COMPOSE_REMOVE_ORPHANS='false')
    for key in ('DOCKER_HOST','DOCKER_CONTEXT','COMPOSE_FILE','COMPOSE_PROJECT_NAME','COMPOSE_ENV_FILES'):env.pop(key,None)
    def resolve(selected):
        cmd=['/usr/bin/docker','--host','unix:///var/run/docker.sock','compose','--project-directory',wd,'-p','zoebuild-runner']
        for p in envfiles:cmd+=['--env-file',p]
        for p in selected:cmd+=['-f',p]
        try:
            config=json.loads(subprocess.check_output(cmd+['config','--format','json'],cwd=wd,env=env,stdin=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=60))
            hashes=subprocess.check_output(cmd+['config','--hash','runner'],cwd=wd,env=env,stdin=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=60).decode().split()
        except (subprocess.SubprocessError,ValueError):raise RuntimeError('RECONCILIATION_RENDERER_COMPOSE_RESOLUTION') from None
        need(len(hashes)==2 and hashes[0]=='runner' and HEX.fullmatch(hashes[1]),'RECONCILIATION_RENDERER_COMPOSE_HASH')
        return config,hashes[1]
    before,old_hash=resolve(files[:-1]);current,new_hash=resolve(files)
    need((old_hash,new_hash)==(RENDERER_V18_BEFORE,RENDERER_V18_AFTER),'RECONCILIATION_RENDERER_COMPOSE_HASH')
    wanted=copy.deepcopy(before);wanted['services']['runner']['environment'][RENDERER_V18_KEY]=RENDERER_V18_ID
    need(wanted==current and current['services']['runner']['image']==RECOVERED_RUNNER,'RECONCILIATION_RENDERER_UNRELATED_CONFIG_DRIFT')
    need([v for v in cfg.get('Env',[]) if v.startswith(RENDERER_V18_KEY+'=')]==[RENDERER_V18_KEY+'='+RENDERER_V18_ID] and row['HostConfig']['Memory']==row['HostConfig']['MemorySwap']==1073741824,'RECONCILIATION_RENDERER_LIVE_SETTINGS')
    return True


def ingress_reconciliation_start(base):
    # Called under the deployment lock, before the signer admission closes.
    root=base/'runs'/SUPERSEDED_RUN;j=json.loads(read(root/'routine-journal.json',8388608))
    recovered=reconciled(base,root,j);need(recovered is not None,'RECONCILIATION_SIGNER_BASELINE_REQUIRED')
    value,manual,_,_=recovered
    pin=value['proofs']['web']['live_sha256']
    need(live_reconciliation(base,'web',manual)==pin,'RECONCILIATION_SIGNER_BASELINE_DRIFT')
    return pin


def retired_ingress_predecessor(base,e,row,prior_live):
    # A passed, root-owned signer-only journal attests to the original
    # transport quiescence and checked candidate Compose recreation. Rebuild
    # the old proof with that exact predecessor; never rewrite its digest.
    name=RECOVERED_SIGNER_NAME;cfg=row['Config'];labels=cfg['Labels'];restart=row['HostConfig']['RestartPolicy']
    need(cfg['Image']==RECOVERED_SUCCESSOR_SIGNER and row['Image']==RECOVERED_SUCCESSOR_SIGNER.split('@')[1] and labels.get('org.opencontainers.image.revision')==RECOVERED_SUCCESSOR_REV,'RECONCILIATION_SIGNER_SUCCESSOR_IMAGE')
    parent=base/'ingress-retirement';safe(parent,True);matches=[]
    for directory in sorted(parent.iterdir()):
        need(HEX.fullmatch(directory.name),'RECONCILIATION_SIGNER_JOURNAL_PATH');safe(directory,True)
        j=json.loads(read(directory/'journal.json',8388608))
        if j.get('candidate_identity',[None])[0]==row['Id']:matches.append((directory,j))
    need(len(matches)==1,'RECONCILIATION_SIGNER_JOURNAL_COUNT')
    directory,j=matches[0];old=j['old_identity'];new=j['candidate_identity'];transition=j['recovered_baseline_transition'];review=j['review'];auto=j['auto_evidence']
    need(j['schema']==1 and j['status']=='passed' and j['historical_outcome']=='unknown' and j['candidate_image']==RECOVERED_SUCCESSOR_SIGNER and HEX.fullmatch(j['tool_sha256']) and HEX.fullmatch(j['stage_sha256']),'RECONCILIATION_SIGNER_JOURNAL')
    need(len(old)==4 and old[0]==directory.name and old[1]==RECOVERED_SIGNER.split('@')[1] and old[0]!=row['Id'] and new==[row['Id'],row['Image'],row['State']['StartedAt'],row['RestartCount']],'RECONCILIATION_SIGNER_PROCESS')
    need(transition=={'prior_live_sha256':prior_live,'old_config_sha256':e['candidate_hash'],'new_config_sha256':labels.get('com.docker.compose.config-hash'),'restart_policy':restart} and HEX.fullmatch(transition['new_config_sha256']),'RECONCILIATION_SIGNER_TRANSITION')
    need(review['container_id']==old[0] and review['image_id']==old[1] and review['restart_count']==old[3] and review['disposition']=='retire-transport-only-preserve-unknown-no-replay' and review['historical_outcome']=='unknown','RECONCILIATION_SIGNER_REVIEW')
    need(auto['baseline_revision']==RECOVERED_REV and auto['stage_sha256']==j['stage_sha256'] and auto['historical_outcome']=='unknown' and auto['external_provider_outcomes_verified'] is False and set(review['authority_evidence'])=={'upstream','generation','payments','uploads','database','provider','publication'} and all(v=='sha256:'+digest(canonical(auto))+':'+k for k,v in review['authority_evidence'].items()),'RECONCILIATION_SIGNER_REVIEW_PIN')
    events=j['events'];expected=['historical-review-recorded','ingress-close-intent','historical-transport-wait','historical-transport-quiescent','stop-intent','stopped','historical-proxy-stopped','create-started','created-stopped','start-requested','docker-health-passed','restart-policy-intent','ingress-open-intent','ingress-open-verified']
    need([x['event'] for x in events]==expected,'RECONCILIATION_SIGNER_EVENT_SEQUENCE')
    details={x['event']:x['details'] for x in events}
    q=details['historical-transport-quiescent']
    need(details['historical-review-recorded']=={'outcome':'unknown','review_sha256':digest(canonical(review))} and details['ingress-close-intent']=={'previously_closed':False} and q['id']==old[0] and q['samples']==3 and q['drained'] is False and q['historical_outcome']=='unknown' and len(q['socket_samples'])==3 and all(x['fd_set_stable'] is True and not x['socket_counts']['upstream_3004'] for x in q['socket_samples']),'RECONCILIATION_SIGNER_DRAIN_PROOF')
    need(details['stop-intent']=={'name':name,'id':old[0],'restart_policy':restart} and details['stopped']['id']==old[0] and details['historical-proxy-stopped']=={'id':old[0],'historical_outcome':'unknown'} and details['created-stopped']=={'service':name,'id':new[0],'image':new[1],'mode':'candidate'} and details['docker-health-passed']=={'service':name,'id':new[0],'mode':'candidate'} and details['restart-policy-intent']=={'id':new[0],'policy':restart} and details['ingress-open-verified']=={'id':new[0]},'RECONCILIATION_SIGNER_ACCEPTANCE')
    stage_dir=base/'update-staging';safe(stage_dir,True);stage=json.loads(read(stage_dir/(j['stage_sha256']+'.json'),8388608))
    need(digest(canonical(stage))==j['stage_sha256'] and stage['role']=='web' and stage['host']==socket.gethostname() and stage['baseline_manifest_sha256']==MANIFEST_PIN and stage['activation_authorized'] is False and stage['release']['release']==RECOVERED_SUCCESSOR_REV and stage['release']['runtime_policy']['ingress_signer_image']==RECOVERED_SUCCESSOR_SIGNER,'RECONCILIATION_SIGNER_STAGE')
    plans=[x for x in stage['services'] if x['name']==name];need(len(plans)==1,'RECONCILIATION_SIGNER_STAGE_SERVICE');plan=plans[0]
    need(plan['old_container_id']==old[0] and plan['old_image_id']==old[1] and plan['rollback_image']==RECOVERED_SIGNER and plan['candidate_image_id']==new[1] and plan['candidate_image']==RECOVERED_SUCCESSOR_SIGNER,'RECONCILIATION_SIGNER_STAGE_IDENTITY')
    overlays=directory/'overlays';safe(overlays,True);overlay=overlays/(name+'-candidate.json')
    need(read(overlay)==canonical(plan['overlays']['candidate'])+b'\n' and labels.get('com.docker.compose.project.config_files','').split(',')==plan['compose_files']+[str(overlay)] and labels.get('com.docker.compose.project')==plan['project'] and labels.get('com.docker.compose.service')==plan['service'] and labels.get('com.docker.compose.project.working_dir')==plan['working_directory'],'RECONCILIATION_SIGNER_OVERLAY')
    # The original Compose inputs (including admin-support successor) must
    # still match the stage. The next canonical stage repeats effective config
    # and environment checks; never accept an unreviewed extra layer.
    for file,pin in stage['config_sha256'].items():
        p=Path(file);need(p.is_absolute() and p.resolve()==p and p.is_file() and not p.is_symlink() and digest(p.read_bytes())==pin,'RECONCILIATION_SIGNER_STAGE_CONFIG_DRIFT')
    return {'id':old[0],'image_id':old[1],'config_sha256':e['candidate_hash'],'restart_policy':restart}


def live_reconciliation(base,role,manual,prior_live=None):
    # The manual journal only proves an accepted prior rollout. Check its exact
    # selected images and Compose config hashes, not a generic healthy marker.
    entries={e['name']:e for e in manual['entries']};names=RECOVERED_NAMES[role]
    need(len(entries)==len(manual['entries']) and set(entries)==set(names),'RECONCILIATION_SERVICE_SCOPE')
    recorded_restart={e['details']['name']:e['details']['restart'] for e in manual['events'] if e['event']=='stop-intent' and 'restart' in e.get('details',{})}
    extras=['zoebuild-web-zoebuild-fly-receiver-1'] if role=='web' else []
    ordered=sorted([*names,*extras]);rows=json.loads(subprocess.check_output(['/usr/bin/docker','--host','unix:///var/run/docker.sock','container','inspect',*ordered],stdin=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=30))
    need(len(rows)==len(ordered),'RECONCILIATION_LIVE_COUNT');proof={}
    for name,row in zip(ordered,rows):
        state=row['State'];cfg=row['Config'];labels=cfg.get('Labels') or {};restart=row['HostConfig']['RestartPolicy']
        need(row['Name']=='/'+name and HEX.fullmatch(row['Id']) and state['Running'] is True and state.get('Health',{}).get('Status')=='healthy' and restart['Name'] in ('','no','always','unless-stopped','on-failure') and type(restart['MaximumRetryCount']) is int and restart['MaximumRetryCount']>=0,'RECONCILIATION_LIVE_HEALTH:'+name.replace('-','_').upper())
        if name in recorded_restart:need(restart==recorded_restart[name],'RECONCILIATION_RESTART_POLICY_DRIFT')
        if name in names:
            e=entries[name];ref=names[name]
            need(e['new']==ref and e['new_id']==ref.split('@')[1] and HEX.fullmatch(e['candidate_hash']),'RECONCILIATION_LIVE_IMAGE_OR_CONFIG')
            if role=='web' and name==RECOVERED_SIGNER_NAME and prior_live is not None and row['Image']!=e['new_id']:
                proof[name]=retired_ingress_predecessor(base,e,row,prior_live)
                continue
            need(row['Image']==e['new_id'] and cfg['Image']==ref and labels.get('org.opencontainers.image.revision')==RECOVERED_REV,'RECONCILIATION_LIVE_IMAGE_OR_CONFIG')
            if labels.get('com.docker.compose.config-hash')!=e['candidate_hash']:
                need(role=='infra' and name=='zoebuild-runner-runner-1' and renderer_v18_config(e,row),'RECONCILIATION_LIVE_IMAGE_OR_CONFIG')
        else:
            receiver=manual['receiver'];need(row['Id']==receiver['id'] and row['Image']==receiver['image'] and restart==receiver['policy'],'RECONCILIATION_RECEIVER_DRIFT')
        proof[name]={'id':row['Id'],'image_id':row['Image'],'config_sha256':labels.get('com.docker.compose.config-hash'),'restart_policy':restart}
    gate=base/('ingress-admission' if role=='web' else 'runner-admission');s=gate.lstat();need(stat.S_ISDIR(s.st_mode) and s.st_uid==0 and stat.S_IMODE(s.st_mode)==0o755 and gate.resolve()==gate,'RECONCILIATION_GATE_DIRECTORY')
    need({p.name for p in gate.iterdir()}==(set() if role=='web' else {'open'}),'RECONCILIATION_ADMISSION_CLOSED')
    if role=='infra':
        s=(gate/'open').lstat();need(stat.S_ISREG(s.st_mode) and s.st_uid==0 and s.st_nlink==1 and s.st_size==0 and stat.S_IMODE(s.st_mode)==0o444,'RECONCILIATION_RUNNER_MARKER')
    return digest(canonical(proof))


def reconciliation_proof(base,role):
    manual,policy,_=static_reconciliation(base,role);assert_old_inactive()
    for root in (base/'runs').iterdir():
        p=root/'routine-journal.json'
        if HEX.fullmatch(root.name) and root.name!=SUPERSEDED_RUN and p.exists():
            safe(root,True);need(json.loads(read(p,8388608))['status'] in TERMINAL,'RECONCILIATION_OTHER_ROUTINE')
    return {'role':role,'manual_sha256':MANUAL_PINS[role][1],'superseded_sha256':SUPERSEDED_PINS[role][1],'historical_sha256':HISTORICAL_PINS[role][1],'historical_scope':policy['scope'],'live_sha256':live_reconciliation(base,role,manual)}


def reconciliation_value(proofs):
    need(isinstance(proofs,dict) and set(proofs)==set(MANUAL_PINS),'RECONCILIATION_PEERS')
    for role,p in proofs.items():
        need(isinstance(p,dict) and set(p)=={'role','manual_sha256','superseded_sha256','historical_sha256','historical_scope','live_sha256'} and p['role']==role and p['manual_sha256']==MANUAL_PINS[role][1] and p['superseded_sha256']==SUPERSEDED_PINS[role][1] and p['historical_sha256']==HISTORICAL_PINS[role][1] and HEX.fullmatch(p['live_sha256']),'RECONCILIATION_PEER_PROOF')
    scope=proofs['web']['historical_scope'];need(isinstance(scope,dict) and set(scope)=={'schema','run_id','manifest_sha256','web_plan','infra_plan'} and scope['schema']==1 and all(HEX.fullmatch(scope[k]) for k in ('web_plan','infra_plan')) and scope==proofs['infra']['historical_scope'] and scope['run_id']==HISTORICAL_RUN and scope['manifest_sha256']==MANIFEST_PIN,'RECONCILIATION_PEER_SCOPE')
    return {'schema':1,'kind':'verified-manual-baseline-supersession','revision':RECOVERED_REV,'superseded_run':SUPERSEDED_RUN,'historical_policy_sha256':HISTORICAL_POLICY,'historical_bundle_sha256':HISTORICAL_BUNDLE,'proofs':proofs,'activation_authorized':False,'canonical_activation_claimed':False}


def reconciled(base,root,journal):
    # This is not a new terminal status. Every other unresolved run stays
    # blocked. Keep the old journal byte-for-byte and authenticate the separate
    # record on every future guard, including while new services are fenced.
    path=root/RECOVERY_FILE
    if root.name!=SUPERSEDED_RUN or not os.path.lexists(path):return None
    role=journal['role'];manual,policy,bundle=static_reconciliation(base,role)
    value=json.loads(read(path,8388608));need(value==reconciliation_value(value['proofs']) and value['proofs'][role]['historical_scope']==policy['scope'],'RECONCILIATION_RECORD_DRIFT')
    need(digest(read(root/'routine-journal.json',8388608))==SUPERSEDED_PINS[role][1] and json.loads(read(root/'routine-journal.json',8388608))==journal,'RECONCILIATION_JOURNAL_DRIFT')
    assert_old_inactive()
    return value,manual,policy,bundle


def record_reconciliation(base,role,value):
    # Called only with the deployment lock held. No original journal, service,
    # admission gate, ACL, database or controller file is modified.
    need(value==reconciliation_value(value['proofs']) and reconciliation_proof(base,role)==value['proofs'][role],'RECONCILIATION_LIVE_DRIFT')
    target=base/'runs'/SUPERSEDED_RUN/RECOVERY_FILE
    if os.path.lexists(target):
        need(json.loads(read(target))==value,'RECONCILIATION_RECORD_ALREADY_DIFFERENT');return
    import tempfile
    fd,temp=tempfile.mkstemp(prefix='.reconciliation-',dir=target.parent)
    try:
        with os.fdopen(fd,'wb') as f:f.write(canonical(value)+b'\n');f.flush();os.fsync(f.fileno())
        need(not os.path.lexists(target),'RECONCILIATION_RECORD_ALREADY_DIFFERENT')
        os.replace(temp,target)
        fd=os.open(target.parent,os.O_DIRECTORY|os.O_NOFOLLOW)
        try:os.fsync(fd)
        finally:os.close(fd)
        need(json.loads(read(target))==value,'RECONCILIATION_RECORD_POSTCONDITION')
    finally:
        if os.path.lexists(temp):os.unlink(temp)


def reconciliation_main(mode,role,host,mhash,encoded=None):
    import fcntl
    need(os.geteuid()==0 and socket.gethostname()==host and role in MANUAL_PINS and mhash==MANIFEST_PIN,'RECONCILIATION_HOST_SCOPE')
    safe(BASE,True);safe(BASE/'deployment.lock');fd=os.open(BASE/'deployment.lock',os.O_RDWR|os.O_NOFOLLOW)
    try:
        fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
        if mode=='reconcile-review':
            need(encoded is None,'RECONCILIATION_REVIEW_SCOPE');print('RECONCILIATION_PROOF='+canonical(reconciliation_proof(BASE,role)).decode(),flush=True)
        else:
            need(mode=='reconcile-record' and encoded is not None,'RECONCILIATION_RECORD_SCOPE');value=json.loads(base64.b64decode(encoded,validate=True));record_reconciliation(BASE,role,value)
            print('RECONCILIATION_RECORDED='+digest(canonical(value)),flush=True)
    finally:os.close(fd)


def discover(base,role,manifest_sha,revision,image,selected=None,live=None):
    safe(base,True);runs=base/'runs';safe(runs,True);matches=[];recovered=None;journals=[]
    for root in sorted(runs.iterdir()):
        if not HEX.fullmatch(root.name):continue
        journal_path=root/'routine-journal.json'
        if not journal_path.exists():continue
        safe(root,True);journal=json.loads(read(journal_path,8388608))
        if journal.get('status') not in TERMINAL:
            recovered=reconciled(base,root,journal)
            need(recovered is not None,'RETAINED_POLICY_OTHER_ROUTINE_UNCONFIRMED')
            continue
        journals.append((root,journal))
    for root,journal in journals:
        if role=='web':
            if journal.get('status')!='passed' or not any(x.get('event')=='technical-health-passed' for x in journal.get('events',[])):continue
            if not all(journal.get('containers',{}).get(name)==live[name][0] and live[name][1]==image for name in APP_NAMES):continue
        elif root.name!=selected or journal.get('status')!='opened':continue
        # The historical policy is provenance, never the successful activation
        # of the recovered manual application revision.
        if recovered is not None and root.name==HISTORICAL_RUN and revision==RECOVERED_REV:continue
        matches.append(verified_binding(root,role,manifest_sha,revision,image,journal))
    if not matches and recovered is not None and (manifest_sha,revision,image)==(MANIFEST_PIN,RECOVERED_REV,RECOVERED_APP):
        value,manual,policy,bundle=recovered
        need(role=='web' or selected==HISTORICAL_RUN,'RECONCILIATION_SELECTED_SCOPE')
        need(live_reconciliation(base,role,manual,prior_live=value['proofs'][role]['live_sha256'])==value['proofs'][role]['live_sha256'],'RECONCILIATION_BASELINE_DRIFT')
        policy['policy']['ingress_signer_image']=RECOVERED_SIGNER
        policy['scope']={'kind':'recovered-baseline','run_id':HISTORICAL_RUN,'revision':RECOVERED_REV,'reconciliation_sha256':digest(canonical(value)),'historical_scope':policy['scope']}
        return policy,bundle
    need(len(matches)==1,'RETAINED_POLICY_MATCH_COUNT:'+str(len(matches)))
    return matches[0]


def main():
    if sys.argv[1:2] in (['reconcile-review'],['reconcile-record']):return reconciliation_main(*sys.argv[1:])
    role,host,mhash,revision,image,selected=sys.argv[1:]
    need(os.geteuid()==0 and socket.gethostname()==host and role in ('web','infra') and HEX.fullmatch(mhash) and re.fullmatch('[a-f0-9]{40}',revision),'RETAINED_POLICY_HOST_SCOPE')
    need((role=='web' and selected=='-') or (role=='infra' and HEX.fullmatch(selected)),'RETAINED_POLICY_PEER_SCOPE')
    result,bundle=discover(BASE,role,mhash,revision,image,None if role=='web' else selected,live_apps() if role=='web' else None)
    if role=='web':result['bundle_b64']=base64.b64encode(bundle).decode()
    print('RETAINED_RELEASE_POLICY='+json.dumps(result,separators=(',',':')),flush=True)
    print('RETAINED_RELEASE_POLICY_READ_ONLY=YES',flush=True)


if __name__=='__main__':
    try:main()
    except Exception as exc:
        # Do not emit paths, private state or raw SDK exceptions.
        print('RETAINED_POLICY_BLOCKED='+ (str(exc) if isinstance(exc,RuntimeError) and re.fullmatch('[A-Z0-9_:]+',str(exc)) else type(exc).__name__),file=sys.stderr,flush=True)
        sys.exit(1)
