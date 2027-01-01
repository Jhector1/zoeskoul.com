"""Image-only replacement of the existing platform peers during a combined release.

Not an independent deployment entry point. The enclosing release owns admission,
writer/financial fencing, the canonical lock, and durable journal. This phase
preserves the current Compose configuration rather than replaying V20E21 inputs.
"""
import copy
import json
import os
from pathlib import Path
import re
import subprocess

import checks
import coordinated_services as services
import mail_current as current
import platform_schema as schema
import platform_writer_fence as writers
from coordinated_journal import digest, private
from deploy import atomic, require as need

UPSTASH = writers.UPSTASH
# Authorities and their relay before their callers. These are image-only peers;
# Build, Mail, Runner and signer have separate authority/release contracts.
ORDER = (UPSTASH, services.RELAY, services.PAYMENT, services.ACCOUNTS, services.WEB, services.SOCIAL)
SCOPE = {
    services.RELAY: (*services.AUXILIARY_IDENTITIES[services.RELAY][:2], 'payment'),
    UPSTASH: ('zoeskoul-payment', 'payment-upstash-relay', 'payment'),
    services.PAYMENT: ('zoeskoul-payment', 'payment', 'payment'),
    services.ACCOUNTS: ('zoeskoul-accounts', 'accounts', 'accounts'),
    services.WEB: ('web', 'web', 'web'),
    services.SOCIAL: ('web', 'social-challenge-scheduler', 'web'),
}
PINS = {
    'payment': 'fa4d176ba7296528b51ead20d3e975dd653bbd4c07926e8b8e890e53c360ddb7',
    'accounts': '29fe841f99ef58dad8fcc8b7cf77c0cedca76154866797c1951946e6c3a9020a',
    'web': 'fa76a66983dba0ada87527c36c2c360cb85d657a7dbc4a12dc6ae5fe450f1fe4',
}
HEX = r'[a-f0-9]{64}'
LABEL = 'com.docker.compose.'


def reference(name):
    product=SCOPE[name][2]
    return 'ghcr.io/jhector1/zoeskoul-'+product+'@sha256:'+PINS[product]


def run(args):
    # No caller Compose overrides and no stdout/stderr containing credentials
    # in exceptions. Use absolute Docker binary and root-local context.
    try:
        return subprocess.run(args, check=True, stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=360,
            env={'PATH':'/usr/bin:/bin','HOME':'/root','COMPOSE_IGNORE_ORPHANS':'true',
                 'COMPOSE_REMOVE_ORPHANS':'false'}).stdout
    except (OSError, subprocess.SubprocessError):
        raise RuntimeError('PLATFORM_REPLACEMENT_COMMAND_FAILED') from None


def spec_for(name, row):
    labels=row['Config']['Labels']
    project,lane,_=SCOPE[name]
    spec,env=current.compose_spec(labels)
    need((spec['project'],spec['service'])==(project,lane) and
         row['Name']=='/'+name and spec['compose_files'], 'PLATFORM_REPLACEMENT_SCOPE:'+name)
    return spec,env


def file_pins(spec,env):
    files=spec['compose_files']+env
    need(len(set(files))==len(files),'PLATFORM_REPLACEMENT_DUPLICATE_FILES')
    pins={p:checks.file_digest(Path(p)) for p in files}
    need(all(pins.values()),'PLATFORM_REPLACEMENT_INPUT_MISSING')
    return pins


def config_hash(cmd,lane,command=run):
    row=command(cmd+['config','--hash',lane]).decode().split()
    need(len(row)==2 and row[0]==lane and re.fullmatch(HEX,row[1]),'PLATFORM_REPLACEMENT_COMPOSE_HASH')
    return row[1]


def render(cmd,lane,command=run):
    doc=json.loads(command(cmd+['config','--format','json']))
    need(lane in doc['services'],'PLATFORM_REPLACEMENT_SERVICE_MISSING')
    return doc['services'][lane]


def validate_delta(name,before,after):
    expected=copy.deepcopy(before)
    expected.update(image=reference(name),pull_policy='never')
    need(after==expected and not any(before.get(k) for k in ('build','privileged','network_mode','pid','ipc','devices','cap_add','use_api_socket'))
         and not any('docker.sock' in str(v) for v in before.get('volumes',[]))
         and not before.get('ports') and before.get('container_name',name)==name,
         'PLATFORM_REPLACEMENT_COMPOSE_DELTA:'+name)
    if name not in (services.SOCIAL,services.RELAY):
        need(before.get('healthcheck',{}).get('test') and not before['healthcheck'].get('disable'),
             'PLATFORM_REPLACEMENT_HEALTHCHECK:'+name)


def overlay(directory,name,*,create=False):
    p=directory/(name+'.image.json')
    value={'services':{SCOPE[name][1]:{'image':reference(name),'pull_policy':'never'}}}
    if create and not os.path.lexists(p):atomic(p,value)
    private(p)
    need(json.loads(p.read_bytes())==value,'PLATFORM_REPLACEMENT_OVERLAY_DRIFT:'+name)
    return p


def build_plan(directory, observed, *, rows=services.rows, command=run, inspect=checks.inspect):
    """Bind the approved discovery roster to fresh local render and image metadata.

    Creates only private image-overlay files, does not pull or start containers.
    No rendered environment values are returned or stored in the plan.
    """
    private(directory,True)
    live=rows();result={}
    need(set(observed)==set(ORDER),'PLATFORM_REPLACEMENT_DISCOVERY_SCOPE')
    for name in ORDER:
        row=live[name];seen=observed[name];labels=row['Config']['Labels']
        need(services.healthy(row) and row['Id']==seen['id'] and row['Image']==seen['image_id']
             and row['Config']['Image']==seen['ref'] and reference(name)==seen['proposed_candidate'],
             'PLATFORM_REPLACEMENT_DISCOVERY_DRIFT:'+name)
        spec,env=spec_for(name,row);lane=spec['service']
        need(spec['working_directory']==seen['compose_dir'] and spec['compose_files']==seen['compose_files'].split(',')
             and set(row['NetworkSettings']['Networks'])==set(seen['networks']),
             'PLATFORM_REPLACEMENT_DISCOVERY_COMPOSE:'+name)
        old=inspect(checks.D,'image',seen['ref'])
        rev=old['Config']['Labels']['org.opencontainers.image.revision']
        need(old['Id']==row['Image'] and seen['ref'] in old['RepoDigests'] and re.fullmatch('[a-f0-9]{40}',rev)
             and (old['Os'],old['Architecture'])==('linux','amd64') and seen['ref']!=reference(name),
             'PLATFORM_REPLACEMENT_OLD_IMAGE:'+name)
        cmd=current.compose_command(spec,env);p=overlay(directory,name,create=True);candidate=cmd+['-f',str(p)]
        pins=file_pins(spec,env)
        before=render(cmd,lane,command);after=render(candidate,lane,command)
        validate_delta(name,before,after)
        old_hash=config_hash(cmd,lane,command);new_hash=config_hash(candidate,lane,command)
        need(before['image']==seen['ref'] and old_hash==labels[LABEL+'config-hash'] and file_pins(spec,env)==pins,
             'PLATFORM_REPLACEMENT_LIVE_CONFIG_DRIFT:'+name)
        result[name]={'spec':spec,'env':env,'files':pins,'overlay':str(p),
                      'baseline':{'container_id':row['Id'],'image':seen['ref'],'revision':rev,
                                  'image_id':row['Image'],'compose_sha256':old_hash},
                      'identity':writers.identity(row),'restart':writers.restart_policy(row),
                      'candidate':reference(name),'candidate_hash':new_hash,
                      'before_render':digest(before),'after_render':digest(after),
                      'networks':sorted(seen['networks'])}
        need(writers.identity(rows()[name])==result[name]['identity'],'PLATFORM_REPLACEMENT_DISCOVERY_DRIFT:'+name)
    return {'revision':schema.RELEASE,'services':result}


def commands(name,p,command=run):
    need(p['candidate']==reference(name) and p['spec']['project']==SCOPE[name][0]
         and p['spec']['service']==SCOPE[name][1] and file_pins(p['spec'],p['env'])==p['files'],
         'PLATFORM_REPLACEMENT_INPUT_DRIFT:'+name)
    lane=p['spec']['service'];base=current.compose_command(p['spec'],p['env']);path=Path(p['overlay'])
    need(overlay(path.parent,name)==path,'PLATFORM_REPLACEMENT_OVERLAY_DRIFT:'+name)
    cmd=base+['-f',str(path)]
    before=render(base,lane,command);after=render(cmd,lane,command)
    validate_delta(name,before,after)
    need(digest(before)==p['before_render'] and digest(after)==p['after_render'] and
         config_hash(base,lane,command)==p['baseline']['compose_sha256'] and
         config_hash(cmd,lane,command)==p['candidate_hash'] and file_pins(p['spec'],p['env'])==p['files'],
         'PLATFORM_REPLACEMENT_RENDER_DRIFT:'+name)
    return cmd


def candidate_identity(name,row,p,image_id):
    labels=row['Config']['Labels']
    need(row['Name']=='/'+name and row['Id']!=p['baseline']['container_id'] and
         row['Image']==image_id and row['Config']['Image']==reference(name) and
         labels[LABEL+'project']==SCOPE[name][0] and labels[LABEL+'service']==SCOPE[name][1] and
         labels[LABEL+'config-hash']==p['candidate_hash'] and
         labels[LABEL+'project.config_files'].split(',')==p['spec']['compose_files']+[p['overlay']] and
         set(row['NetworkSettings']['Networks'])==set(p['networks']) and services.healthy(row) and
         writers.restart_policy(row)==p['restart'], 'PLATFORM_REPLACEMENT_CANDIDATE_DRIFT:'+name)
    return writers.identity(row)


def replace(plan,approved,admitted,*,assert_guard,assert_admission,assert_ready,record,events,proofs,
            rows=services.rows,command=run,inspect=checks.inspect):
    """Actual Compose startup under a qualified enclosing transaction.

    assert_admission must validate the owning controller's live canonical
    reservation, not merely image presence. assert_guard must prove the real
    ingress/financial/workload/infra fence. assert_ready is product-specific
    (Payment liveness while fenced). record durably appends events and proofs.
    No auto-replay after a submitted but unverified replacement.
    """
    need(approved==digest(plan) and plan['revision']==schema.RELEASE and set(plan['services'])==set(ORDER),
         'PLATFORM_REPLACEMENT_APPROVAL')
    need(set(admitted)=={reference(n) for n in ORDER} and all(re.fullmatch('sha256:'+HEX,x) for x in admitted.values()),
         'PLATFORM_REPLACEMENT_ADMISSION_SCOPE')
    expected=[phase+':'+n for n in ORDER for phase in ('platform-peer-start-intent','platform-peer-started')]
    history=[e for e in events if e.startswith(('platform-peer-start-intent:','platform-peer-started:'))]
    need(history==expected[:len(history)],'PLATFORM_REPLACEMENT_HISTORY')
    for name in ORDER:
        p=plan['services'][name];ref=reference(name);image_id=admitted[ref]
        start,done=('platform-peer-start-intent:'+name,'platform-peer-started:'+name)
        def guard():
            assert_guard();assert_admission(name,p,image_id)
            im=inspect(checks.D,'image',ref)
            need(im['Id']==image_id and ref in im['RepoDigests'] and (im['Os'],im['Architecture'])==('linux','amd64') and
                 im['Config']['Labels']['org.opencontainers.image.revision']==schema.RELEASE,'PLATFORM_REPLACEMENT_IMAGE_DRIFT:'+name)
        guard();cmd=commands(name,p,command)
        row=rows()[name]
        if start not in events:
            # The shared shutdown roster includes Upstash as a required
            # stopped dependency, after its Payment caller.
            need(writers.identity(row)==p['identity'],'PLATFORM_REPLACEMENT_BASELINE_DRIFT:'+name)
            writers.verify_stopped(name,row)
            record(start,{'baseline':p['identity'],'candidate':image_id,'compose':p['candidate_hash']})
            need(start in events,'PLATFORM_REPLACEMENT_JOURNAL_NOT_UPDATED')
            guard();need(commands(name,p,command)==cmd,'PLATFORM_REPLACEMENT_INPUT_DRIFT:'+name)
            current_row=rows()[name]
            need(writers.identity(current_row)==p['identity'],'PLATFORM_REPLACEMENT_BASELINE_DRIFT:'+name)
            writers.verify_stopped(name,current_row)
            command(cmd+['up','-d','--no-deps','--no-build','--pull','never','--force-recreate','--wait','--wait-timeout','240',p['spec']['service']])
        guard();need(commands(name,p,command)==cmd,'PLATFORM_REPLACEMENT_INPUT_DRIFT:'+name)
        identity=candidate_identity(name,rows()[name],p,image_id)
        assert_ready(name,identity)
        need(candidate_identity(name,rows()[name],p,image_id)==identity,'PLATFORM_REPLACEMENT_READY_DRIFT:'+name)
        if done not in events:record(done,identity)
        need(done in events and proofs.get(done)==identity,'PLATFORM_REPLACEMENT_JOURNAL_NOT_UPDATED')
    assert_guard()
    return {n:proofs['platform-peer-started:'+n] for n in ORDER}
