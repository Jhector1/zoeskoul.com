"""Read-only prior routine continuity export; executed on canonical host via sudo."""
import base64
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


def discover(base,role,manifest_sha,revision,image,selected=None,live=None):
    safe(base,True);runs=base/'runs';safe(runs,True);matches=[]
    for root in sorted(runs.iterdir()):
        if not HEX.fullmatch(root.name):continue
        journal_path=root/'routine-journal.json'
        if not journal_path.exists():continue
        safe(root,True);journal=json.loads(read(journal_path,8388608))
        need(journal.get('status') in TERMINAL,'RETAINED_POLICY_OTHER_ROUTINE_UNCONFIRMED')
        if role=='web':
            if journal.get('status')!='passed' or not any(x.get('event')=='technical-health-passed' for x in journal.get('events',[])):continue
            if not all(journal.get('containers',{}).get(name)==live[name][0] and live[name][1]==image for name in APP_NAMES):continue
        elif root.name!=selected or journal.get('status')!='opened':continue
        matches.append(verified_binding(root,role,manifest_sha,revision,image,journal))
    need(len(matches)==1,'RETAINED_POLICY_MATCH_COUNT:'+str(len(matches)))
    return matches[0]


def main():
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
