"""Storage transition for deploy.py. Local Docker host only, no implicit build/pull/prune."""
import argparse
import copy
import json
import os
from pathlib import Path
import re
import socket
import subprocess
import time

import activation as a
import mail_release as mail

BUILD = ('zoebuild', 'zoebuild-generation-worker', 'zoebuild-private-authority')
AI = ('zoeai', 'interactive', 'generation', 'media', 'research')
R2 = {a.MEDIA_TARGET, a.PUBLISH_TARGET, mail.STORAGE_CREDENTIAL}
URL = 'http://zoestorage:8078'
GATE = 'zoestorage'
HOSTING = ('zoehosting','zoehosting-worker')
KEY_NAMES = {'zoeai':'ZOESTORAGE_AI_SECRET','zoebuild':'ZOESTORAGE_BUILD_SECRET',
             'source':'ZOESTORAGE_SOURCE_SECRET','hosting':'ZOESTORAGE_HOSTING_SECRET'}


def client_keys(name):
    if name in BUILD:return {'zoebuild'}
    if name=='media':return {'zoeai'}
    if name==HOSTING[0]:return {'source'}
    if name==HOSTING[1]:return {'source','hosting'}
    return set()
need = a.need


def binding(project, services, product, revision):
    need(re.fullmatch('[a-f0-9]{40}', revision), 'STORAGE_REVISION')
    need(re.fullmatch('[a-z0-9][a-z0-9_-]+', project['name']), 'STORAGE_PROJECT')
    refs = set()
    for name in services:
        s = project['services'][name]
        ref = s['image']
        need(re.fullmatch(r'ghcr\.io/jhector1/zoeskoul-' + product + '@sha256:[a-f0-9]{64}', ref)
             and not any(s.get(x) for x in ('privileged','build','network_mode','volumes_from','use_api_socket')),
             'STORAGE_IMAGE_OR_PRIVILEGE')
        refs.add(ref)
    need(all(not set(project['services'][n].get('environment',{})).intersection({
        'ZOESTORAGE_DATABASE_URL','ZOESTORAGE_BUILD_SECRET','ZOESTORAGE_AI_SECRET'}) for n in services),
        'STORAGE_INLINE_SECRET')
    need(len(refs) == 1, 'STORAGE_MIXED_VERSION')
    return dict(spec=project, names=list(services), ref=refs.pop(), revision=revision)


def client(s, network, product, secret_file):
    env = s.setdefault('environment', {})
    need(not any(k.startswith('ZOESTORAGE_') or k == 'ZOEBUILD_PUBLICATION_STORAGE_MODE' for k in env),
         'STORAGE_MODE_DRIFT')
    s['volumes'] = [m for m in s.get('volumes', []) if m['target'] not in R2]
    s['networks'][network] = None
    env['ZOESTORAGE_INTERNAL_URL'] = URL
    if product == 'zoebuild':
        env['ZOEBUILD_PUBLICATION_STORAGE_MODE'] = 'remote'
    need(Path(secret_file).is_absolute(), 'STORAGE_SECRET_PATH')
    s.setdefault('env_file', []).append(secret_file)


HEX = r'[0-9a-f]{64}'
SHA = r'[0-9a-f]{40}'
SIGNER = 'zoebuild-web-zoebuild-ingress-signer-1'
RENEWAL = 'zoebuild-web-zoebuild-hosted-renewal-1'
DATABASE = 'zoeskoul-postgres17'


def overlaps(path, protected):
    p = Path(path)
    return any(p==Path(q) or p in Path(q).parents for q in protected)


def secret_sources(plan):
    s = plan['gateway']['spec']['services'][GATE]
    return {*plan['keys'].values(), *s['env_file'], *(v['source'] for v in s['volumes'])}


def protected_sources(plan):
    return secret_sources(plan) | {m['source'] for g in plan['local']
        for s in g['spec']['services'].values() for m in s.get('volumes',[]) if m['target'] in R2}


def image_set(groups):
    return {g['spec']['name']:dict(ref=g['ref'],revision=g['revision']) for g in groups}


def validate_scope(p):
    sources = secret_sources(p)
    gate = p['gateway']['spec']['services'][GATE]
    need(len(sources)==len(p['keys'])+1+len(gate['volumes']) and all(
        Path(x).is_absolute() and '..' not in Path(x).parts for x in sources),'STORAGE_SECRET_PATH')
    sources=protected_sources(p)
    for mode in ('local','remote'):
        for g in p[mode]:
            for name,s in g['spec']['services'].items():
                allowed = name in g['names'] or name in mail.STORAGE_LANES
                for v in s.get('volumes',[]):
                    src = v.get('source','')
                    dest = v['target']
                    need('..' not in Path(src).parts and '..' not in Path(dest).parts and
                         Path(dest).name!='docker.sock', 'STORAGE_MOUNT_PATH')
                    if mode=='local' and allowed and dest in R2:
                        # Compose config omits the false default. Pin it again for re-rendering.
                        v.setdefault('bind',{}).setdefault('create_host_path',False)
                        need(v['type']=='bind' and v['read_only'] and
                             v['bind']['create_host_path'] is False and
                             ((dest==mail.STORAGE_CREDENTIAL and name.startswith('zoemail') and
                               src==str(mail.PRIVATE/g['spec']['name'].removeprefix('zoemail-')/'zoemail-r2.json')) or
                              (name in BUILD and dest in {a.MEDIA_TARGET,a.PUBLISH_TARGET} and
                               (dest==a.MEDIA_TARGET or name in a.PUBLISH_SERVICES) and
                               any(m['target']==dest and m['source']==src for m in gate['volumes']))),
                             'STORAGE_ROLLBACK_CREDENTIAL')
                    else:
                        need(not overlaps(src,sources) and not overlaps(dest,R2) and
                             not src.endswith('-r2.json'),'STORAGE_CLIENT_CREDENTIAL')
                for f in s.get('env_file',[]):
                    expected = client_keys(name)
                    need(Path(f).is_absolute() and (f not in sources or
                         mode=='remote' and f in {p['keys'][key] for key in expected}),'STORAGE_ENV_FILE')
                need(not any(re.search('(^AWS_|R2_(?!ARCHIVE$)|ZOESTORAGE_DATABASE|ZOESTORAGE_.*SECRET)',k)
                             for k in s.get('environment',{})), 'STORAGE_INLINE_SECRET')


def hosting_group(d,net):
    # Enrollment is explicit. No new services or credentials in an ordinary
    # successor of a pre-Hosting head. The activation fence remains in place.
    proof=d['hostingCandidate']
    spec=d['hosting']
    need(spec['name']=='zoehosting' and set(spec['services'])==set(HOSTING)
         and proof['branch']=='main' and proof['platform']=='linux/amd64'
         and proof['smoke']=='isolated-pass' and type(proof['protocol']) is int and proof['protocol']==1
         and re.fullmatch(HEX,proof['base']) and all(type(proof[k]) is int and proof[k]>0 for k in ('attempt','run')),
         'STORAGE_HOSTING_CANDIDATE')
    group=binding(spec,list(HOSTING),'zoehosting',proof['revision'])
    for network in spec['networks'].values():
        if network.get('ipam')=={}:network.pop('ipam')
    need(group['ref']==proof['ref'] and spec['networks']['storage']==dict(external=True,name=net)
         and spec['networks']['control']==dict(external=True,name='zoehosting-private')
         and spec['networks']['db']==dict(external=True,name='zoeskoul_db_private')
         and set(spec['networks'])=={'control','storage','db','outbound'}
         and spec['networks']['outbound']=={'name':'zoehosting_outbound'},'STORAGE_HOSTING_NETWORK')
    for name,s in spec['services'].items():
        api=name==HOSTING[0]
        role='api' if api else 'worker'
        expected=dict(ZOEHOSTING_PROCESS=role)
        if api:expected.update(ZOEHOSTING_BIND='private')
        else:expected.update(ZOEBUILD_PUBLICATION_STORAGE_MODE='remote',ZOEBUILD_RUNTIME_DEPENDENCY_EXPORT='1')
        # Compose v2 may omit env_file from its normalized JSON. Supply
        # only the fixed role file, never an arbitrary operator path.
        need(not s.get('env_file') or s['env_file']==['/etc/zoehosting/'+role+'.env'],'STORAGE_HOSTING_ENV')
        s['env_file']=['/etc/zoehosting/'+role+'.env']
        need(set(s)<={'environment','tmpfs','networks','user','read_only','cap_drop','security_opt',
                      'pull_policy','image','init','restart','volumes','stop_grace_period','command',
                      'entrypoint','env_file'} and s.get('init') is True and s.get('restart')=='unless-stopped'
             and s.get('stop_grace_period')=='20s' and s['environment']==expected and s.get('tmpfs')==['/tmp:rw,nosuid,nodev,noexec,mode=1777']
             and all(v is None or v=={} for v in s['networks'].values())
             and set(s['networks'])==({'storage','db','outbound'}|({'control'} if api else set()))
             and s['user']=='node' and s['read_only'] and s['cap_drop']==['ALL']
             and s['security_opt']==['no-new-privileges:true'] and s['pull_policy']=='never'
             and not any(s.get(k) for k in ('ports','cap_add','devices','command','entrypoint',
                 'pid','ipc','extra_hosts','secrets','configs','healthcheck','container_name')),
             'STORAGE_HOSTING_PRIVILEGES')
        mounts={'zoebuild-custom-domain.json':'/home/node/.zoeskoul/secrets/zoebuild-custom-domain.json'} if api else {
            'authority-ca.pem':'/run/zoebuild-authority-tls/ca.pem'}
        need(len(s['volumes'])==len(mounts) and all(v['type']=='bind' and v['read_only']
             and v.get('bind',{}).get('create_host_path',False) is False for v in s['volumes'])
             and {v['source']:v['target'] for v in s['volumes']}==
             {'/etc/zoehosting/'+k:v for k,v in mounts.items()},'STORAGE_HOSTING_MOUNTS')
        for v in s['volumes']:v.setdefault('bind',{})['create_host_path']=False
        s['environment']['ZOESTORAGE_INTERNAL_URL']=URL
        s['env_file'].extend(d['keys'][key] for key in sorted(client_keys(name)))
    return group


def render(doc):
    """Inputs are approved Compose JSON with absolute bind paths and unexpanded env files."""
    d = copy.deepcopy(doc)
    need(d['branch'] == 'main' and d['protocol'] == 1, 'STORAGE_MAIN_OR_PROTOCOL')
    need(type(d['protocol']) is int and re.fullmatch('[1-9][0-9]{15,19}',d['cluster']),
         'STORAGE_CLUSTER')
    proof=d['candidate']
    need(proof['branch']=='main' and proof['platform']=='linux/amd64' and
         proof['smoke']=='isolated-pass' and type(proof['protocol']) is int and proof['protocol']==1 and
         re.fullmatch(HEX,proof['base']) and all(type(proof[k]) is int and proof[k]>0 for k in ('attempt','run')),
         'STORAGE_CANDIDATE')
    net = d['network']
    need(re.fullmatch('[a-z0-9][a-z0-9_-]{3,80}', net) and net not in ('bridge','host','none'),
         'STORAGE_NETWORK')
    if d.get('mail'):
        mail.validate(d['mail'],allow_workspace=True)
        need(d['mail']['cluster']==d['cluster'],'STORAGE_MAIL_CLUSTER')
    tenants = sorted(d['mail']['tenants'],key=mail.route) if d.get('mail') else []
    overlay = mail.storage_overlay(tenants)
    g = d['gateway']
    need(g['name']==GATE and set(g['services'])=={GATE} and
         g['networks']=={'private':{'external':True,'name':net}}, 'STORAGE_GATEWAY')
    s = g['services'][GATE]
    need(s.get('read_only') and s.get('cap_drop')==['ALL'] and 'no-new-privileges:true' in s['security_opt']
         and not s.get('ports') and s.get('env_file') and set(s['networks'])=={'private'}, 'STORAGE_GATEWAY_SECURITY')
    env = s['environment']
    need(env.get('ZOESTORAGE_BIND')=='private' and env.get('ZOESTORAGE_PUBLICATION_ENABLED')=='1'
         and env.get('HOME')=='/home/node', 'STORAGE_GATEWAY_MODE')
    need(set(env)=={'HOME','ZOESTORAGE_BIND','ZOESTORAGE_PUBLICATION_ENABLED'} and
         len(s['env_file'])==1 and not any(s.get(k) for k in
         ('cap_add','devices','entrypoint','command','user','pid','ipc','extra_hosts','secrets','configs')),
         'STORAGE_GATEWAY_OVERRIDE')
    env['ZOESTORAGE_RECLAMATION_ENABLED']='1' if d.get('qualification') else '0'
    if tenants:
        aug = overlay['services'][GATE]
        s['networks'] = aug['networks']
        g['networks'].update(overlay['networks'])
        env.update(aug['environment'])
        mount = aug['volumes'][0]
        mount['source'] = d['mailFile']
        s['volumes'].append(mount)
        mail.storage_namespace(d['namespace'])
    expected = R2 if tenants else R2 - {mail.STORAGE_CREDENTIAL}
    need(len(s['volumes'])==len(expected) and {v['target'] for v in s['volumes']}==expected and
         all(v['type']=='bind' and v['read_only'] and Path(v['source']).is_absolute() and
             v['bind']['create_host_path'] is False for v in s['volumes']), 'STORAGE_CREDENTIALS')
    gateway = binding(g, [GATE], GATE, proof['revision'])
    need(gateway['ref']==proof['ref'],'STORAGE_CANDIDATE_IMAGE')
    companions=d['companions']
    need({SIGNER,RENEWAL,DATABASE}<=set(companions),'STORAGE_HOSTING_INVENTORY')
    for name,b in companions.items():
        need(re.fullmatch('[a-zA-Z0-9_-]+',name) and re.fullmatch(r'[a-z0-9./_-]+@sha256:'+HEX,b['ref'])
             and type(b['private']) is bool and (name!=DATABASE or b['private']) and
             (not b['ref'].startswith('ghcr.io/jhector1/') or re.fullmatch(SHA,b['revision'])),
             'STORAGE_COMPANION')
    for name,suffix in [(SIGNER,'zoebuild-ingress-signer'),(RENEWAL,'zoebuild')]:
        need(companions[name]['ref'].startswith('ghcr.io/jhector1/zoeskoul-'+suffix+'@'),
             'STORAGE_HOSTING_IDENTITY')
    include_hosting='hostingCandidate' in d
    required=set(KEY_NAMES) if include_hosting else {'zoeai','zoebuild'}
    need(include_hosting==('hosting' in d) and set(d['keys'])==required
         and len(set(d['keys'].values()))==len(required),'STORAGE_SECRET_PATH')
    if include_hosting:
        need(not d.get('qualification') and not any(n.startswith('zoehosting-') for n in companions),
             'STORAGE_HOSTING_SCOPE')
    # First AI enrollment has no local AI service or rollback image.
    # Keep the explicit declaration in the sealed config; never synthesize
    # a previous deployment from the new candidate. Mutation remains gated
    # until canonical admission and live absence/recovery are qualified.
    first_ai = d.get('firstAIEnrollment', False)
    need(type(first_ai) is bool,'STORAGE_AI_ENROLLMENT')
    plans = {}
    for mode in ('local','remote'):
        bundle = d[mode]
        remote = mode=='remote'
        versions=bundle['versions']
        products={'zoebuild'} if first_ai and not remote else {'zoeai','zoebuild'}
        need(set(bundle)<=products|{'versions','tenants'} and set(versions)==products,
             'STORAGE_PRODUCT_VERSIONS')
        need(products<=set(bundle),'STORAGE_CLIENT_PROJECT')
        groups = []
        for product, names, project in [('zoeai',AI,'zoeai'),('zoebuild',BUILD,'zoebuild-web')]:
            if product not in products:continue
            p = bundle[product]
            need(p['name']==project and set(p['services'])==set(names),'STORAGE_CLIENT_PROJECT')
            rev=versions[product]
            if product=='zoeai':
                need(all(x['environment'].get('ZOEAI_ROLE')==('gateway' if n=='zoeai' else 'worker')
                         for n,x in p['services'].items()) and
                     {n:x['environment'].get('ZOEAI_LANES') for n,x in p['services'].items()}==
                     dict(zoeai=None,interactive='interactive,live-edit',generation='application-generation',
                          media='media-generation',research='research'),
                     'STORAGE_AI_LANES')
            if remote:
                aliases=[k for k,v in p['networks'].items() if v.get('name')==net]
                need(len(aliases)<=1 and 'zoestorage' not in p['networks'],'STORAGE_CLIENT_NETWORK')
                alias=aliases[0] if aliases else GATE
                p['networks'][alias]={'external':True,'name':net}
                for name in (names if product=='zoebuild' else ['media']):
                    client(p['services'][name], alias, product, d['keys'][product])
            groups.append(binding(p,names,product,rev))
        if remote and include_hosting:
            need(all(not name.startswith('zoehosting') for group in groups for name in group['names']),
                 'STORAGE_HOSTING_SCOPE')
            build=next(g for g in groups if g['spec']['name']=='zoebuild-web')
            for name in BUILD[:2]:
                svc=build['spec']['services'][name]
                need(svc['environment'].get('ZOEHOSTING_MODE')=='private','STORAGE_HOSTING_CUTOVER')
            web=build['spec']['services'][BUILD[0]]
            need(web['environment'].get('ZOEHOSTING_INTERNAL_URL')=='http://zoehosting:8079'
                 and any(build['spec']['networks'][n].get('name')=='zoehosting-private'
                         and build['spec']['networks'][n].get('external') for n in web['networks']),
                 'STORAGE_HOSTING_CONTROL')
            groups.append(hosting_group(d,net))
        need(set(bundle.get('tenants',{}))=={mail.route(t) for t in tenants},'STORAGE_TENANTS')
        for t in tenants:
            p = bundle['tenants'][mail.route(t)]
            rev=d['mail']['source' if remote else 'rollbackSource']
            if 'deploymentProfile' in t:
                need(set(p['services'])==set(mail.WORKSPACE_LANES) and all(
                    p['services'][n]['environment'].get('ZOEMAIL_'+flag)=='0'
                    for n in mail.WORKSPACE_LANES if n.startswith('zoemail')
                    for flag in mail.WORKSPACE_DISABLED),'STORAGE_MAIL_WORKSPACE_DRIFT')
            for n in set(mail.active(t)) & {'clamd','listmonk'}:
                companion=companions[p['name']+'-'+n+'-1']
                need(companion['ref']==p['services'][n]['image'] and
                     companion['ref'].endswith('@sha256:'+d['mail'][n]),'STORAGE_MAIL_ENGINE')
            if remote:
                mail.remote_storage_plan(p,t,d['namespace'])
            names = [k for k in mail.active(t) if k.startswith('zoemail')]
            group = binding(p,names,'zoemail',rev)
            need(group['ref'].endswith('@sha256:'+d['mail']['mail' if remote else 'previous']) and
                 p['name']=='zoemail-'+mail.route(t) and
                 rev==d['mail']['source' if remote else 'rollbackSource'], 'STORAGE_MAIL_IDENTITY')
            groups.append(group)
        for group in groups:
            for name in group['names']:
                service = group['spec']['services'][name]
                env = service.get('environment',{})
                need(not any(k.endswith('_SECRET') and k.startswith('ZOESTORAGE_') for k in env),
                     'STORAGE_INLINE_SECRET')
                if not remote:
                    targets={m['target'] for m in service.get('volumes',[]) if m.get('read_only') and m['type']=='bind'}
                    if name in BUILD:
                        need(a.MEDIA_TARGET in targets and (name not in a.PUBLISH_SERVICES or a.PUBLISH_TARGET in targets),
                             'STORAGE_ROLLBACK_CREDENTIAL')
                    if name in ('zoemail','zoemail-archive','zoemail-sync','zoemail-inventory'):
                        need(mail.STORAGE_CREDENTIAL in targets,'STORAGE_ROLLBACK_CREDENTIAL')
                    need('ZOESTORAGE_INTERNAL_URL' not in env and env.get('ZOEMAIL_STORAGE_MODE','local')=='local'
                         and env.get('ZOEBUILD_PUBLICATION_STORAGE_MODE','local')=='local', 'STORAGE_LOCAL_MODE')
                else:
                    for v in service.get('volumes',[]):
                        target = Path(v['target'])
                        need(not any(target==Path(r) or target in Path(r).parents for r in R2)
                             and not str(v.get('source','')).endswith('-r2.json') and
                             target.name!='docker.sock', 'STORAGE_CLIENT_CREDENTIAL')
        plans[mode] = groups
    cohort=image_set([gateway,*plans['remote']])
    compat=d['compatibility']
    need(compat['images']==cohort and compat['protocols']=={n:1 for n in cohort}
         and all(type(v) is int for v in compat['protocols'].values()) and
         re.fullmatch(HEX,compat['reviewSha256']),'STORAGE_INCOMPATIBLE')
    p=dict(plans, gateway=gateway, candidate=proof, host=d['host'], network=net, keys=d['keys'],
           cluster=d['cluster'], mail=d.get('mail'), namespace=d.get('namespace'), companions=companions,
           compatibility=compat, qualification=d.get('qualification'), source=d['fromRelease'])
    if include_hosting:p['hostingCandidate']=d['hostingCandidate']
    if first_ai:p['firstAIEnrollment']=True
    validate_scope(p)
    if p['qualification']:
        q=p['qualification']
        scope=copy.deepcopy(dict(p,qualification=None))
        scope['gateway']['spec']['services'][GATE]['environment']['ZOESTORAGE_RECLAMATION_ENABLED']='0'
        need(q['scope']==signature(scope) and
             all(re.fullmatch(HEX,q[k]) for k in ('dockerSha256','providerSha256','recoverySha256')),
             'STORAGE_RECLAMATION_QUALIFICATION')
    return p


def signature(plan):
    return a.sha(a.canonical(plan))


def groups(release):
    config=release['config']
    if release['mode']=='remote':
        return [config['gateway'],*config['remote']]
    return config['local']


def first_only_projects(config):
    # The gateway has a separate legacy rollback contract. AI and Hosting
    # cannot be silently adopted as existing services during first enrollment.
    return {g['spec']['name'] for g in config['remote']}-{g['spec']['name'] for g in config['local']}


def first_admission_refs(config):
    """Partition the first remote cohort by its actual prior release roster."""
    new=first_only_projects(config)|{GATE}
    groups_=[config['gateway'],*config['remote']]
    return ({g['ref'] for g in groups_ if g['spec']['name'] in new},
            {g['ref'] for g in groups_ if g['spec']['name'] not in new})


def first_admission_ids(state,config):
    first,consumers=first_admission_refs(config)
    need(not first.intersection(consumers),'STORAGE_ADMISSION_SCOPE')
    result={}
    for key,expected in (('firstAdmission',first),('consumerAdmission',consumers)):
        ids=state.get(key)
        need(isinstance(ids,dict) and set(ids)==expected and
             all(isinstance(v,str) and re.fullmatch(r'sha256:[a-f0-9]{64}',v) for v in ids.values()),
             'STORAGE_FIRST_INSTALL_ADMISSION_REQUIRED')
        result.update(ids)
    need(len(set(result.values()))==len(result),'STORAGE_ADMISSION_IDENTITIES')
    return result


def tracks(release, prior):
    result={}
    for g in groups(release):
        for service in g['names']:
            name=g['spec']['name']+'-'+service+'-1'
            old=prior.get(name,{})
            rollback=old.get('current') if old.get('current')!=g['ref'] else old.get('rollback')
            revision=old.get('revision') if old.get('current')!=g['ref'] else old.get('rollbackRevision')
            result[name]=dict(current=g['ref'],rollback=rollback,revision=g['revision'],rollbackRevision=revision)
    return result


def load_state(c,path):
    if not os.path.lexists(path):
        return {}
    need(path.is_file() and not path.is_symlink(),'STORAGE_STATE_PATH')
    state=c.read(path)
    stamp=state.pop('seal',None)
    need(state.get('schema')==2 and signature(state)==stamp,'STORAGE_STATE_REVIEW_REQUIRED')
    return dict(state,seal=stamp)


def save(c,path,state,**values):
    # Archive before replacing the head. A crash between the two atomic
    # writes leaves the previous head valid and archiving it again is safe.
    if state:
        archive=path.with_name('storage-event-'+state['seal']+'.json')
        if archive.exists():
            need(c.read(archive)==state,'STORAGE_HISTORY_DRIFT')
        else:
            c.atomic(archive,state)
    event=dict(state,**values)
    event.pop('seal',None)
    event.update(time=c.now(),parent=state.get('seal'),event=os.urandom(16).hex(),schema=2)
    event['seal']=signature(event)
    c.atomic(path,event)
    return event


def proposal(doc,state):
    intent=doc['intent']
    source=doc['fromRelease']
    need(source==(state.get('seal','bootstrap') if state.get('phase') in (None,'remote','local')
                 else state['fromRelease']), 'STORAGE_STALE_RELEASE')
    if intent=='activate':
        target=dict(mode='remote',config=render(doc))
    elif intent=='rollback':
        target=state.get('rollback')
        need(target and target['mode']=='remote' and state['current']['mode']=='remote',
             'STORAGE_NO_REMOTE_ROLLBACK')
    else:
        need(intent=='legacy' and state and state['current']['mode']=='remote' and
             re.fullmatch(HEX,doc.get('legacyReviewSha256','')), 'STORAGE_LEGACY_REVIEW')
        need('hostingCandidate' not in state['current']['config'],'STORAGE_HOSTING_DRAIN_REQUIRED')
        target=dict(mode='local',config=state['current']['config'])
    plan=dict(intent=intent,fromRelease=source,target=target,legacyReview=doc.get('legacyReviewSha256'))
    config=target['config']
    if state:
        old=state['current']['config']
        need(old.get('firstAIEnrollment',False)==config.get('firstAIEnrollment',False),
             'STORAGE_AI_ENROLLMENT_CHANGE')
        need(all(old[k]==config[k] for k in ('host','cluster','companions','network','keys','local','namespace')),
             'STORAGE_SCOPE_CHANGE')
        # A cancelled first enrollment has a local head without new tracks.
        # Bind the immutable intended remote roster, not the active subset.
        need(set(tracks(dict(mode='remote',config=config),{}))==
             set(tracks(dict(mode='remote',config=old),{})), 'STORAGE_ROSTER_CHANGE')
        if state['phase'] not in ('remote','local'):
            need(signature(plan)==state['plan'],'STORAGE_UNRECONCILED_PLAN')
    return plan



def startup_groups(c,path,state,chosen,engine,admitted):
    """Resume a first-install startup without reissuing an uncertain Compose up.

    Only the enclosing activation transaction may call transition while the
    public/private admission and cross-host guards hold. The sealed Storage
    head records a per-project dispatch and verified container identities.
    Partial projects or changed verified identities require forward review.
    """
    dest=chosen['config']
    ordered=groups(chosen)
    need(chosen['mode']=='remote' and state['phase']=='applying',
         'STORAGE_STARTUP_PHASE')
    projects=[g['spec']['name'] for g in ordered]
    need(len(set(projects))==len(projects),'STORAGE_STARTUP_PROJECTS')
    history=state.get('startup')
    need(isinstance(history,list) and len(history)<=len(ordered) and
         all(isinstance(item,dict) and set(item)=={'project','before','verified'}
             and item['project']==projects[i] and
             (item['verified'] is not None or i==len(history)-1)
             for i,item in enumerate(history)), 'STORAGE_STARTUP_HISTORY')

    def verify(g, entry):
        before=entry['before']
        live=engine.startup_snapshot(g)
        names=set(g['names'])
        need(set(before)==set(live)==names and all(
            row is not None and row['running'] is True and row['status']=='running' and
            row['image']==admitted[g['ref']] and row['ref']==g['ref'] and
            (before[n] is None or before[n]['id']!=row['id'])
            for n,row in live.items()),'STORAGE_STARTUP_OUTCOME_REVIEW:'+entry['project'])
        if entry['verified'] is not None:
            need(live==entry['verified'],'STORAGE_STARTUP_IDENTITY_DRIFT:'+entry['project'])
        if g['spec']['name']==GATE:
            engine.ready(dest)
        else:
            engine.verify(g,True)
        need(engine.startup_snapshot(g)==live,'STORAGE_STARTUP_IDENTITY_DRIFT:'+entry['project'])
        return live

    for i,g in enumerate(ordered):
        engine.verify_admitted(admitted)
        history=state['startup']
        if i<len(history):
            entry=history[i]
        else:
            before=engine.startup_snapshot(g)
            need(set(before)==set(g['names']) and all(
                row is None or row['running'] is False and row['status'] in ('exited','created')
                for row in before.values()),'STORAGE_STARTUP_BASELINE:'+projects[i])
            entry=dict(project=projects[i],before=before,verified=None)
            state=save(c,path,state,startup=[*history,entry])
            need(engine.startup_snapshot(g)==before,'STORAGE_STARTUP_BASELINE_DRIFT:'+projects[i])
            # The intent is already durable. If Compose fails, reentry may
            # observe its outcome but never automatically resubmit it.
            engine.up(g)
        verified=verify(g,entry)
        if entry['verified'] is None:
            state=save(c,path,state,startup=[*state['startup'][:i],dict(entry,verified=verified)])
    instances=engine.accept(chosen)
    for g,entry in zip(ordered,state['startup']):
        verified=entry['verified']
        need(engine.startup_snapshot(g)==verified and all(
            instances.get(g['spec']['name']+'-'+n+'-1')==row['id']
            for n,row in verified.items()),'STORAGE_STARTUP_ACCEPTANCE_DRIFT:'+entry['project'])
    return state,instances


def adopt_combined_drain(c,plan,engine,path,*,assert_fenced):
    """Adopt the already stopped cohort in the combined transaction.

    The enclosing transaction holds deployment.lock, has reserved and admitted
    the exact Storage cohort while healthy, and has stopped the original writers
    using the combined writer shutdown. Its live guard must independently prove
    the ingress, jobs, workloads, retained renewal, Web and Infra fences. This
    internal operation never stops/restarts containers or authorizes a release.
    """
    state=load_state(c,path)
    target=plan['target'];config=target['config'];token=signature(plan)
    need(state.get('phase') in ('reserved','drained') and
         state.get('plan')==token and state.get('pending')==target and
         state.get('current',{}).get('mode')=='local' and target['mode']=='remote' and
         config.get('firstAIEnrollment') is True and plan['intent']=='activate',
         'STORAGE_COMBINED_DRAIN_RESERVATION')
    admitted=first_admission_ids(state,config)
    def prove():
        assert_fenced()
        engine.preflight(state['current'],target)
        engine.verify_admitted(admitted)
        engine.verify_combined_drain(state['current'],config,state['instances'])
        assert_fenced()
        need(load_state(c,path)==state,'STORAGE_COMBINED_DRAIN_STATE_DRIFT')
    prove()
    if state['phase']=='drained':
        need(state.get('combinedDrain')==token and re.fullmatch(r'[a-f0-9]{48}',state.get('challenge','')),
             'STORAGE_COMBINED_DRAIN_ORIGIN')
        return state
    return save(c,path,state,phase='drained',challenge=os.urandom(24).hex(),combinedDrain=token)


def transition(c,plan,action,engine,path,evidence=None):
    old=load_state(c,path)
    token=signature(plan)
    target=plan['target']
    config=target['config']
    pending=old.get('phase') not in (None,'local','remote')
    if pending:
        need(old['plan']==token and old['pending']==target,'STORAGE_UNRECONCILED_PLAN')
    else:
        need(plan['fromRelease']==old.get('seal','bootstrap'),'STORAGE_STALE_RELEASE')
        need(action in ('reserve','drain'),'STORAGE_DRAIN_REQUIRED')
    current=old.get('current',dict(mode='local',config=config))
    prior=old.get('tracks',tracks(current,{}))
    if not pending:
        instances=engine.baseline(current,old.get('instances'))
        engine.retained(prior)
        old=save(c,path,old,phase='reserved',instances=instances,current=current,tracks=prior,plan=token,
                 fromRelease=plan['fromRelease'],pending=target,host=config['host'],intent=plan['intent'],
                 challenge=None,review=None,firstAdmission=None,consumerAdmission=None,startup=None)
    if action=='reserve':
        need(old['phase']=='reserved','STORAGE_ALREADY_DRAINING')
        return
    if action=='stage-first':
        need(old['phase']=='reserved' and config.get('firstAIEnrollment') is True,
             'STORAGE_FIRST_ADMISSION_RESERVATION')
        engine.baseline(current,old['instances'])
        engine.retained(prior)
        ids=engine.stage_first(plan)
        expected,_=first_admission_refs(config)
        need(isinstance(ids,dict) and set(ids)==expected and len(set(ids.values()))==len(expected)
             and all(re.fullmatch(r'sha256:[a-f0-9]{64}',v) for v in ids.values()),
             'STORAGE_FIRST_ADMISSION_IDENTITIES')
        need(not old.get('firstAdmission') or old['firstAdmission']==ids,'STORAGE_FIRST_ADMISSION_DRIFT')
        if old.get('firstAdmission')!=ids:
            save(c,path,old,firstAdmission=ids)
        return
    if action=='stage-consumers':
        need(old['phase']=='reserved' and config.get('firstAIEnrollment') is True
             and old.get('firstAdmission'),'STORAGE_CONSUMER_ADMISSION_RESERVATION')
        engine.baseline(current,old['instances'])
        engine.retained(prior)
        ids=engine.stage_consumers(plan)
        _,expected=first_admission_refs(config)
        need(isinstance(ids,dict) and set(ids)==expected and len(set(ids.values()))==len(expected)
             and all(re.fullmatch(r'sha256:[a-f0-9]{64}',v) for v in ids.values()),
             'STORAGE_CONSUMER_ADMISSION_IDENTITIES')
        need(not old.get('consumerAdmission') or old['consumerAdmission']==ids,'STORAGE_CONSUMER_ADMISSION_DRIFT')
        if old.get('consumerAdmission')!=ids:
            save(c,path,old,consumerAdmission=ids)
        return
    if action=='cancel':
        need(old['phase']=='reserved','STORAGE_ALREADY_DRAINING')
        engine.baseline(current,old['instances'])
        save(c,path,old,phase=current['mode'],pending=None,action='cancel')
        return
    # First enrollment may never drain a healthy legacy cohort merely
    # because the candidate happens to exist locally. Both independently
    # sealed admission receipts must bind the same exact remote image IDs.
    # Revalidate on interrupted drains and apply/recovery as well.
    first_install=(current['mode']=='local' and target['mode']=='remote'
                   and config.get('firstAIEnrollment') is True)
    admitted=first_admission_ids(old,config) if first_install else None
    engine.preflight(current,target)
    if admitted is not None:
        engine.verify_admitted(admitted)
    if action=='drain':
        need(not (first_install and old['phase']=='applying'),'STORAGE_STARTUP_FORWARD_REVIEW_REQUIRED')
        if old['phase']=='reserved':
            engine.retained(prior)
            engine.baseline(current,old.get('instances'))
        old=save(c,path,old,phase='stopping',challenge=None)
        # The service names are invariant. Stop the union even after a
        # partial apply. Clients must stop before the authority.
        for g in reversed(config['remote']):
            engine.stop(g)
        engine.stop(config['gateway'])
        engine.stopped(config)
        save(c,path,old,phase='drained',challenge=os.urandom(24).hex())
        return
    resuming=(first_install and old['phase']=='applying' and action==plan['intent'])
    need((old['phase']=='drained' or resuming) and action in (plan['intent'],'recover'),'STORAGE_DRAIN_REQUIRED')
    need(evidence and evidence.get('challenge')==old['challenge'] and evidence.get('plan')==token and
         evidence.get('action')==action and type(evidence.get('unresolved')) is int and evidence['unresolved']==0 and
         re.fullmatch(HEX,evidence.get('reviewSha256','')), 'STORAGE_REVIEW_REQUIRED')
    chosen=current if action=='recover' else target
    remote=chosen['mode']=='remote'
    if not remote:
        need(re.fullmatch(HEX,evidence.get('legacyReviewSha256','')) and
             (action=='recover' or evidence['legacyReviewSha256']==plan['legacyReview']),'STORAGE_LEGACY_REVIEW')
    if remote:
        engine.compatible(chosen['config']['compatibility'])
    if remote and chosen['config']['qualification']:
        engine.qualified(chosen['config']['qualification'])
    if resuming:
        need(old['action']==action and old['review']==evidence and isinstance(old.get('startup'),list),
             'STORAGE_STARTUP_REVIEW_DRIFT')
    else:
        engine.stopped(config)
        engine.settled(config,remote)
    if first_install and remote and 'hostingCandidate' in config:
        # The first migration initializes embedded generation 1. The enclosing
        # fenced transaction must close it before private processes can start.
        engine.prepare_closed_hosting(config)
    if not resuming:
        old=save(c,path,old,phase='applying',action=action,review=evidence,
                 startup=[] if first_install and remote else None)
    if first_install and remote:
        old,instances=startup_groups(c,path,old,chosen,engine,admitted)
    else:
        dest=chosen['config']
        if remote:
            engine.up(dest['gateway'])
            engine.ready(dest)
        for group in dest[chosen['mode']]:
            engine.up(group)
            engine.verify(group,remote)
        instances=engine.accept(chosen)
    save(c,path,old,phase=chosen['mode'],pending=None,current=chosen,instances=instances,
         tracks=tracks(chosen,prior),rollback=old.get('rollback') if action=='recover' else current)


def running(row):
    state=row['State']
    return (state['Running'] and not state.get('Paused') and not state.get('Restarting') and not state.get('OOMKilled'))


def healthy(row,required=True):
    return running(row) and row['State'].get('Health',{}).get('Status') in (('healthy',) if required else (None,'healthy'))


class Docker:
    def __init__(self,c,qualification=None,compatibility=None):
        self.compatibility=compatibility
        self.qualification=qualification
        self.controller = c
        self.docker = c.c.D
        self.ids = {}
        self.closed_hosting = None

    def run(self,args,body=None):
        try:
            return subprocess.run(self.docker+args, input=body or b'', stdout=subprocess.PIPE,
                                  stderr=subprocess.DEVNULL, timeout=1200, check=True,
                                  env={'PATH':'/usr/bin:/bin','HOME':'/root'}).stdout
        except subprocess.SubprocessError:
            raise RuntimeError('STORAGE_DOCKER_FAILED') from None

    def compose(self,g,args):
        # Selected services only. Never reconcile unrelated Compose projects.
        spec = g['spec']
        self.run(['compose','--env-file','/dev/null','-p',spec['name'],'-f','-',*args,*g['names']],
                 a.canonical(spec).replace(b'$',b'$$'))

    def inspect_release(self,release):
        p=release['config']
        need(socket.gethostname()==p['host'],'STORAGE_HOST')
        for g in [*groups(release),*p['companions'].values()]:
            ref=g['ref']
            image,=json.loads(self.run(['image','inspect',ref]))
            labels=image['Config'].get('Labels') or {}
            need(ref in image['RepoDigests'] and image['Os']=='linux' and image['Architecture']=='amd64'
                 and (not g.get('revision') or labels.get('org.opencontainers.image.revision')==g['revision']),
                 'STORAGE_REVISION_MISMATCH')
            if ref==p['gateway']['ref']:
                need(image['Config']['User']=='node' and labels.get('org.zoeskoul.storage.protocol')=='1'
                     and labels.get('org.zoeskoul.node-base')==p['candidate']['base'],'STORAGE_GATEWAY_IMAGE')
            if ref==p.get('hostingCandidate',{}).get('ref'):
                need(image['Config']['User']=='node' and labels.get('org.zoeskoul.hosting.protocol')=='1'
                     and labels.get('org.zoeskoul.node-base')==p['hostingCandidate']['base'],'STORAGE_HOSTING_IMAGE')
            self.ids[ref]=image['Id']
        self.files(p,release['mode'])
        self.mail_projects(p,release['mode'])

    def mail_projects(self,p,mode):
        if not p['mail']:
            return
        for tenant in p['mail']['tenants']:
            original=mail.compose(p['mail'],tenant,self.docker+['compose'],rollback=mode=='local')
            if mode=='remote':
                mail.remote_storage_plan(original,tenant,p['namespace'])
            else:
                for s in original['services'].values():
                    for m in s.get('volumes',[]):
                        if m['target']==mail.STORAGE_CREDENTIAL:
                            m.setdefault('bind',{}).setdefault('create_host_path',False)
            need(any(g['spec']==original for g in p[mode]),'STORAGE_MAIL_COMPOSE_DRIFT')

    def files(self,p,mode):
        s=p['gateway']['spec']['services'][GATE]
        for m in s['volumes']:
            path=Path(m['source'])
            need(path.resolve()==path,'STORAGE_CREDENTIAL_ALIAS')
            mail.protected(path)
            if m['target']==mail.STORAGE_CREDENTIAL:
                need(mail.storage_credential_namespace(path)==p['namespace'],'STORAGE_NAMESPACE_DRIFT')
        by_target={m['target']:Path(m['source']) for m in s['volumes']}
        a.distinct_publish_bucket(a.read_media_secret(by_target[a.MEDIA_TARGET],1000),
                                  a.read_media_secret(by_target[a.PUBLISH_TARGET],1000,'publish'))
        if mode=='local':
            for group in p['local']:
                for item in group['spec']['services'].values():
                    for v in item.get('volumes',[]):
                        if v['target']==mail.STORAGE_CREDENTIAL:
                            need(mail.storage_credential_namespace(Path(v['source']))==p['namespace'],
                                 'STORAGE_ROLLBACK_NAMESPACE')
        self.keys={}
        for product in p['keys']:
            name=KEY_NAMES[product]
            path=Path(p['keys'][product])
            mail.protected(path,0)
            line,=path.read_text().splitlines()
            need(path.resolve()==path and re.fullmatch(name+'=[a-f0-9]{64}',line),'STORAGE_KEY_DRIFT')
            self.keys[product]=line
        path=Path(s['env_file'][0])
        mail.protected(path,0)
        self.gateway_env=set(path.read_text().splitlines())
        need(path.resolve()==path and len(self.gateway_env)==len(path.read_text().splitlines())==1+len(self.keys) and
             set(self.keys.values())<=self.gateway_env and
             len({x.split('=')[1] for x in self.keys.values()})==len(self.keys) and
             any(re.fullmatch('ZOESTORAGE_DATABASE_URL=postgresql://zoestorage_runtime:[a-zA-Z0-9_%~.-]+@'
                              'zoeskoul-postgres17(:5432)?/zoeskoul',x) for x in self.gateway_env),
             'STORAGE_GATEWAY_ENV')
        for g in p[mode]:
            for n in g['names']:
                for f in g['spec']['services'][n].get('env_file',[]):
                    if f in p['keys'].values():
                        continue
                    file=Path(f)
                    if n in HOSTING:mail.protected(file,0)
                    need(file.is_file() and file.resolve()==file and
                         not any(re.search(r'(^AWS_|R2_(?!ARCHIVE$)|ZOESTORAGE_|ZOEMAIL_STORAGE_|ZOEBUILD_PUBLICATION_STORAGE_MODE)',
                                           line.strip().partition('=')[0]) for line in file.read_text().splitlines()
                                 if not line.lstrip().startswith('#')),'STORAGE_ENV_DRIFT')

    def baseline(self,current,expected):
        self.releases=[current]
        self.inspect_release(current)
        received=self.accept(current)
        need(expected is None or received==expected,'STORAGE_CURRENT_DRIFT')

        return received

    def stage_first(self,plan):
        hk=self.controller.c.host_housekeeper()
        need(callable(getattr(hk,'storage_first_admission',None)),
             'STORAGE_FIRST_ADMISSION_HOUSEKEEPER_REQUIRED')
        role,host,config=hk.admission_context()
        return hk.storage_first_admission(self.controller.BASE,role,host,config,plan,self.docker)

    def stage_consumers(self,plan):
        hk=self.controller.c.host_housekeeper()
        need(callable(getattr(hk,'storage_consumer_admission',None)),
             'STORAGE_CONSUMER_ADMISSION_HOUSEKEEPER_REQUIRED')
        role,host,config=hk.admission_context()
        kwargs={'platform_slots':self.platform_slots} if hasattr(self,'platform_slots') else {}
        return hk.storage_consumer_admission(self.controller.BASE,role,host,config,plan,self.docker,**kwargs)

    def retained(self,prior):
        for ref,rev in {(t['rollback'],t['rollbackRevision']) for t in prior.values() if t['rollback']}:
            image,=json.loads(self.run(['image','inspect',ref]))
            need(ref in image['RepoDigests'] and image['Config']['Labels']['org.opencontainers.image.revision']==rev,
                 'STORAGE_MISSING_ROLLBACK')

    def preflight(self,current,target):
        self.releases=[current,target]
        for release in self.releases:
            self.inspect_release(release)
        self.plan=target['config']
        self.inventory(self.plan)

    def verify_admitted(self,expected):
        # preflight has inspected every immutable digest, checked revision
        # labels, and resolved each local Docker ID. Do not substitute a tag
        # or infer identity from the registry digest.
        need(all(self.ids.get(ref)==identity for ref,identity in expected.items()),
             'STORAGE_ADMITTED_IMAGE_DRIFT')

    def compatible(self,expected):
        path=self.compatibility
        need(path is not None,'STORAGE_COMPATIBILITY_REQUIRED')
        mail.protected(path,0)
        raw=path.read_bytes()
        need(path.resolve()==path and a.sha(raw)==expected['reviewSha256'],'STORAGE_COMPATIBILITY_RECEIPT')
        proof=json.loads(raw)
        need(proof['images']==expected['images'] and proof['protocols']==expected['protocols']
             and proof['branch']=='main' and proof['passed'] is True,'STORAGE_COMPATIBILITY_SCOPE')

    def qualified(self,q):
        need(self.qualification is not None,'STORAGE_QUALIFICATION_REQUIRED')
        for lane in ('docker','provider','recovery'):
            path=self.qualification/(lane+'.json')
            mail.protected(path,0)
            raw=path.read_bytes()
            need(path.resolve()==path and a.sha(raw)==q[lane+'Sha256'],'STORAGE_QUALIFICATION_RECEIPT')
            proof=json.loads(raw)
            need(proof['scope']==q['scope'] and proof['lane']==lane and proof['passed'] is True,
                 'STORAGE_QUALIFICATION_SCOPE')

    def settled(self,p,remote):
        # Approved local database only. Query both durable dispatch journals
        # under one snapshot after all writers have stopped.
        sql="""BEGIN READ ONLY;
        SET LOCAL statement_timeout='10s';
        SELECT system_identifier FROM pg_control_system()
        WHERE NOT pg_is_in_recovery()
          AND NOT EXISTS (SELECT FROM public."ZoeStorageMutation" WHERE confirmed IS NULL"""
        if not remote:
            sql+=" OR action='retire'"
        sql+=""") AND NOT EXISTS (SELECT FROM public."ZoeStorageBufferedDispatch" WHERE confirmed IS NULL);
        COMMIT;"""
        result=self.run(['exec','-u','postgres',DATABASE,'psql','-XwAtq','-v','ON_ERROR_STOP=1',
                         '-d','zoeskoul','-c',sql])
        need(result.decode().splitlines()==[p['cluster']],'STORAGE_UNSETTLED_OR_WRONG_CLUSTER')

    def inventory(self,p):
        allowed={}
        for release in self.releases:
            for group in groups(release):
                for name in group['names']:
                    allowed.setdefault((group['spec']['name'],name),set()).add(self.ids[group['ref']])
        ids=self.run(['ps','-aq','--no-trunc']).decode().split()
        rows=json.loads(self.run(['container','inspect',*ids])) if ids else []
        found={}
        peers={}
        sources=protected_sources(p)
        # Baseline inspection has only the accepted local release in scope.
        # During an interrupted apply both releases are in scope, so exact
        # candidate containers can be identified and stopped for recovery.
        absent=first_only_projects(p) if all(r['mode']=='local' for r in self.releases) else set()
        for row in rows:
            labels=row['Config'].get('Labels') or {}
            pair=tuple(labels.get('com.docker.compose.'+x) for x in ('project','service'))
            name=row['Name'].lstrip('/')
            need(not any(pair[0]==project or name==project or name.startswith(project+'-')
                         or row['Config']['Image'].startswith('ghcr.io/jhector1/zoeskoul-'+project+'@')
                         or row['Config']['Image'].startswith('ghcr.io/jhector1/zoeskoul-'+project+':')
                         for project in absent),'STORAGE_FIRST_ENROLLMENT_ALREADY_PRESENT')
            if pair in allowed:
                need(name=='-'.join([*pair,'1']) and pair not in found and row['Image'] in allowed[pair],
                     'STORAGE_CONTAINER_DRIFT')
                found[pair]=row
                continue
            if pair==(GATE,GATE) and not row['State']['Running']:
                # Stopped gateway left by explicit legacy rollback. Its image
                # remains protected by Docker and the canonical housekeeper.
                need(name=='zoestorage-zoestorage-1' and row['State']['Status']=='exited' and
                     row['Config']['Image'].startswith(mail.STORAGE_IMAGE),'STORAGE_STOPPED_GATEWAY')
                continue
            need(not any(overlaps(m['Destination'],R2) or overlaps(m.get('Source',''),sources) or
                         m.get('Source','').endswith('-r2.json') for m in row['Mounts']) and
                 not any(x.startswith('ZOESTORAGE_') for x in row['Config'].get('Env') or []),
                 'STORAGE_UNKNOWN_CONSUMER')
            if (p.get('firstAIEnrollment') and 'hostingCandidate' in p and
                    name=='zoebuild-web-zoebuild-fly-receiver-1' and
                    pair==('zoebuild-web','zoebuild-fly-receiver')):
                # The combined writer fence owns this process, including its
                # stopped interval. It has no DB, Storage or tenant membership.
                need(set(row['NetworkSettings']['Networks'])=={
                    'zoebuild-editor-ingress','zoebuild-web_zoebuild_receiver_authority'} and
                    not row['HostConfig']['Privileged'],'STORAGE_RECEIVER_SCOPE')
                continue
            if name in p['companions']:
                b=p['companions'][name]
                need(row['Image']==self.ids[b['ref']] and healthy(row,False),'STORAGE_COMPANION_DRIFT')
                peers[name]=row
            else:
                need(pair[0] not in {project for project,_ in allowed} and
                     not str(pair[0]).startswith('zoemail-') and pair[0]!=GATE,'STORAGE_UNREVIEWED_SERVICE')
        need(set(peers)==set(p['companions']),'STORAGE_COMPANION_MISSING')
        self.peers=peers
        self.networks(p,found,peers)
        return found

    def networks(self,p,found,peers):
        for key,n in p['gateway']['spec']['networks'].items():
            net,=json.loads(self.run(['network','inspect',n['name']]))
            need(net['Driver']=='bridge' and net['Name']==n['name'],'STORAGE_NETWORK_DRIFT')
            members=set(net.get('Containers') or {})
            if key=='private':
                expected={r['Id'] for name,r in peers.items() if p['companions'][name]['private']}
                need(expected<=members,'STORAGE_PRIVATE_PEER_MISSING')
                allowed=expected|{r['Id'] for (proj,_),r in found.items() if proj in (GATE,'zoeai','zoebuild-web','zoehosting')}
            else:
                tenant=n['name'].removesuffix('-mail_storage')
                labels=net.get('Labels') or {}
                need(net['Internal'] and labels.get('zoemail.scope')=='mail_storage' and
                     labels.get('zoemail.tenant')==tenant.removeprefix('zoemail-'),'STORAGE_TENANT_NETWORK')
                allowed={r['Id'] for (project,name),r in found.items()
                         if project==GATE or project==tenant and name in mail.STORAGE_LANES}
            need(members<=allowed,'STORAGE_NETWORK_PEERS')

    def accept(self,release):
        self.plan=p=release['config']
        remote=release['mode']=='remote'
        if remote:
            self.ready(p)
        for g in p[release['mode']]:
            self.verify(g,remote)
        rows=self.inventory(p)
        if not remote:
            need(not rows.get((GATE,GATE),{}).get('State',{}).get('Running'),'STORAGE_LEGACY_GATEWAY')
            need(not any(row['State']['Running'] for (project,_),row in rows.items()
                         if project in first_only_projects(p)), 'STORAGE_FIRST_ENROLLMENT_STILL_RUNNING')
        return {r['Name'][1:]:r['Id'] for r in [*rows.values(),*self.peers.values()] if r['State']['Running']}

    def stop(self,g):
        # Partial first installation may have created only some lanes, or
        # none. Never invoke Compose against absent or unrelated services.
        rows=self.inventory(self.plan)
        names=[n for n in g['names'] if (g['spec']['name'],n) in rows]
        if names:
            self.compose(dict(g,names=names),['stop','--timeout','940'])

    def verify_combined_drain(self,current,p,expected):
        """No synthetic new-service identities and no replaced old writers."""
        from platform_writer_fence import verify_stopped
        expected_pairs={(g['spec']['name'],n):g for g in groups(current) for n in g['names']}
        names={'-'.join([*pair,'1']) for pair in expected_pairs}
        need(set(expected)==names|set(p['companions']),'STORAGE_COMBINED_BASELINE_ROSTER')
        rows=self.inventory(p)
        need(set(rows)==set(expected_pairs),'STORAGE_COMBINED_STOPPED_ROSTER')
        for pair,g in expected_pairs.items():
            name='-'.join([*pair,'1']);row=rows[pair]
            need(row['Id']==expected[name] and row['Image']==self.ids[g['ref']] and
                 row['Config']['Image']==g['ref'],'STORAGE_COMBINED_STOPPED_IDENTITY:'+name)
            verify_stopped(name,row)
        need(set(self.peers)==set(p['companions']) and all(
            r['Id']==expected[n] and healthy(r,False) for n,r in self.peers.items()),
             'STORAGE_COMBINED_COMPANION_DRIFT')

    def stopped(self,p):
        need(all(r['State']['Status'] in ('exited','created') for r in self.inventory(p).values()),
             'STORAGE_STILL_RUNNING')

    def hosting_snapshot(self):
        import hosting_transition as hosting
        raw=self.run(['exec','-i','-u','postgres',DATABASE,'psql','-XwAtq','-v','ON_ERROR_STOP=1',
                      '-d','zoeskoul'],('BEGIN READ ONLY; SET LOCAL timezone=\'UTC\';'+hosting.SNAPSHOT+'; COMMIT;').encode())
        return json.loads(raw)

    def prepare_closed_hosting(self,p):
        snapshot=self.hosting_snapshot()
        need(snapshot['cluster']==p['cluster'] and snapshot['database']=='zoeskoul' and
             snapshot['clean'] is True and snapshot['mode']=='closed' and snapshot['generation']==2 and
             snapshot['tickets']==[] and '20270102040000_zoehosting_delegation' in snapshot['schema'],
             'STORAGE_FIRST_HOSTING_GATE_NOT_CLOSED')
        self.closed_hosting=snapshot

    def assert_closed_hosting(self):
        need(self.closed_hosting is not None and self.hosting_snapshot()==self.closed_hosting,
             'STORAGE_FIRST_HOSTING_GATE_DRIFT')

    def preflight_hosting(self,cid):
        self.assert_closed_hosting()
        self.run(['exec',cid,'node','-e',
                  "fetch('http://127.0.0.1:8079/preflight',{signal:AbortSignal.timeout(5000)}).then(r=>process.exit(r.status===204?0:1)).catch(()=>process.exit(1))"])
        self.assert_closed_hosting()

    def startup_snapshot(self,g):
        rows=self.inventory(self.plan)
        result={}
        for name in g['names']:
            row=rows.get((g['spec']['name'],name))
            if row is None:
                result[name]=None
                continue
            result[name]=dict(id=row['Id'],image=row['Image'],ref=row['Config']['Image'],
                              status=row['State']['Status'],running=bool(running(row)),
                              started=row['State']['StartedAt'],restarts=row['RestartCount'])
        return result

    def up(self,g):
        args=['up','-d','--no-build','--pull','never','--no-deps','--force-recreate']
        if g['spec']['name']!='zoehosting' or self.closed_hosting is None:
            self.compose(g,args+['--wait','--wait-timeout','180'])
            return
        # The image's Docker healthcheck is /ready and must fail while closed.
        # Keep it unchanged, but await both exact private /preflight endpoints.
        self.assert_closed_hosting()
        self.compose(g,args)
        deadline=time.monotonic()+180
        while True:
            self.assert_closed_hosting()
            rows=self.inventory(self.plan)
            candidates=[rows.get(('zoehosting',n)) for n in g['names']]
            if all(row and row['Image']==self.ids[g['ref']] and row['Config']['Image']==g['ref']
                   and running(row) for row in candidates):
                try:
                    for row in candidates:self.preflight_hosting(row['Id'])
                except RuntimeError:
                    self.assert_closed_hosting()
                else:
                    return
            need(time.monotonic()<deadline,'STORAGE_FIRST_HOSTING_PREFLIGHT_TIMEOUT')
            time.sleep(2)

    def verify(self,g,remote):
        rows = self.inventory(self.plan)
        for name in g['names']:
            row = rows[g['spec']['name'],name]
            closed=name in HOSTING and self.closed_hosting is not None
            need((running(row) if closed else healthy(row)) and row['Image']==self.ids[g['ref']] and row['Config']['Image']==g['ref']
                 and not row['HostConfig']['Privileged'], 'STORAGE_CONTAINER')
            env = row['Config']['Env']
            mounts = row['Mounts']
            spec = g['spec']['services'][name]
            networks=row['NetworkSettings']['Networks']
            expected={g['spec']['networks'][n]['name'] for n in spec['networks']}
            need(expected==set(networks),'STORAGE_NETWORK_DRIFT')
            if name==GATE:
                hc=row['HostConfig']
                configured=self.gateway_env|{k+'='+v for k,v in spec['environment'].items()}
                actual=[x for x in env if x.startswith(('ZOESTORAGE_','HOME=','AWS_','R2_'))]
                need(set(actual)==configured and len(actual)==len(configured) and
                     not hc.get('PublishAllPorts') and hc.get('PidMode')!='host' and hc.get('IpcMode')!='host'
                     and row['Config']['User']=='node' and hc.get('CapDrop')==['ALL'] and not hc.get('CapAdd')
                     and any(x in hc['SecurityOpt'] for x in ('no-new-privileges','no-new-privileges:true'))
                     and all(GATE in (n.get('Aliases') or []) for n in networks.values()),
                     'STORAGE_GATEWAY_PERMISSIONS')
                need(not row['HostConfig'].get('PortBindings') and row['HostConfig']['ReadonlyRootfs']
                     and all(m['Type']=='bind' or (m['Type']=='tmpfs' and m['Destination']=='/tmp') for m in mounts)
                     and {(v['source'],v['target'],False) for v in spec['volumes']}==
                     {(m.get('Source'),m['Destination'],m['RW']) for m in mounts if m['Type']!='tmpfs'}
                     and {v['name'] for v in g['spec']['networks'].values()}==
                     set(row['NetworkSettings']['Networks']), 'STORAGE_GATEWAY_DRIFT')
                continue
            need([x for x in env if x.startswith('ZOESTORAGE_INTERNAL_URL=')]==
                 (['ZOESTORAGE_INTERNAL_URL='+URL] if remote and (name not in AI or name=='media') else []),'STORAGE_CLIENT_MODE')
            if name in BUILD and remote:
                need('ZOEBUILD_PUBLICATION_STORAGE_MODE=remote' in env,'STORAGE_PUBLICATION_MODE')
            if name.startswith('zoemail') and remote:
                need('ZOEMAIL_STORAGE_MODE=remote' in env and 'ZOEMAIL_STORAGE_NAMESPACE='+self.plan['namespace'] in env,
                     'STORAGE_MAIL_MODE')
            if not remote:
                need(all((m['Type']=='bind' and not m['RW']) if m['Destination'] in R2 else
                         not overlaps(m.get('Source',''),protected_sources(self.plan)) and
                         not overlaps(m['Destination'],R2) and not m.get('Source','').endswith('-r2.json')
                         for m in mounts) and
                     {(m['Source'],m['Destination'],m['RW']) for m in mounts if m['Destination'] in R2}==
                     {(m['source'],m['target'],False) for m in spec.get('volumes',[]) if m['target'] in R2} and
                     not any(x.startswith(('ZOESTORAGE_','ZOEMAIL_STORAGE_MODE=remote',
                                           'ZOEBUILD_PUBLICATION_STORAGE_MODE=remote')) for x in env),
                     'STORAGE_LEGACY_DRIFT')
            if remote:
                need(not any(overlaps(m.get('Source',''),protected_sources(self.plan)) or
                             overlaps(m['Destination'],R2) or m['Destination'] in R2 or m.get('Source','').endswith('-r2.json') for m in mounts)
                     and not any(re.search('(^AWS_|R2_(?!ARCHIVE$)|ZOESTORAGE_DATABASE)',x.split('=',1)[0]) for x in env),
                     'STORAGE_CLIENT_CREDENTIAL')
                secrets = {x for x in env if x.startswith('ZOESTORAGE_') and '_SECRET=' in x}
                expected = {self.keys[k] for k in client_keys(name)}
                if 'hostingCandidate' in self.plan and name in BUILD[:2]:
                    need('ZOEHOSTING_MODE=private' in env,'STORAGE_HOSTING_CUTOVER')
                if name in HOSTING:
                    keys={s.partition('=')[0] for s in env}
                    need(not any(k.startswith(('ZOEBUILD_APP_DB_ADMIN_', 'ZOEBUILD_APP_DB_RECOVERY_',
                         'ZOEBUILD_SECRET_MASTER_KEY', 'ZOEBUILD_PREVIEW_AUTHORITY_', 'ZOEHOSTING_JOURNAL_PASSWORD'))
                         for k in keys) and ('ZOEHOSTING_DELEGATE_SECRET' in keys)==(name==HOSTING[1]),
                         'STORAGE_HOSTING_CREDENTIAL_SCOPE')
                    hc=row['HostConfig']
                    need(row['Config']['User']=='node' and hc['ReadonlyRootfs'] and not hc.get('PortBindings')
                         and not hc.get('PublishAllPorts') and hc.get('CapDrop')==['ALL'] and not hc.get('CapAdd')
                         and any(v in hc['SecurityOpt'] for v in ('no-new-privileges','no-new-privileges:true'))
                         and all(k+'='+v in env for k,v in spec['environment'].items())
                         and {(m['Source'],m['Destination'],m['RW']) for m in mounts if m['Type']!='tmpfs'}==
                             {(v['source'],v['target'],False) for v in spec['volumes']},'STORAGE_HOSTING_CONTAINER')
                need(secrets==expected,'STORAGE_CLIENT_SECRETS')
                if closed:self.preflight_hosting(row['Id'])
                if name in HOSTING or name in BUILD or name=='media' or name in mail.STORAGE_LANES:
                    self.probe(row['Id'],URL)

    def probe(self,cid,url):
        self.run(['exec',cid,'node','-e',
                  "fetch('"+url+"/ready',{signal:AbortSignal.timeout(5000)}).then(r=>process.exit(r.status===204?0:1))"])

    def ready(self,p):
        self.plan=p
        self.verify(p['gateway'],True)
        self.probe(self.inventory(p)[GATE,GATE]['Id'],'http://127.0.0.1:8078')


def main(c,argv):
    parser=argparse.ArgumentParser(prog='deploy.sh storage')
    parser.add_argument('action',choices=['plan','reserve','stage-first','stage-consumers','cancel','drain','activate','rollback','legacy','recover'])
    parser.add_argument('manifest',type=Path)
    parser.add_argument('--approve-plan')
    parser.add_argument('--review',type=Path)
    parser.add_argument('--qualification',type=Path)
    parser.add_argument('--compatibility',type=Path)
    args=parser.parse_args(argv)
    path=c.BASE/'storage-transition.json'
    if args.action=='plan':
        plan=proposal(c.read(args.manifest),load_state(c,path))
        print('STORAGE_PLAN_SHA256='+signature(plan))
        config=plan['target']['config']
        print('STORAGE_QUALIFICATION_SCOPE='+(config['qualification'] or {}).get('scope',signature(config)))
        return
    # The first install is a combined transaction. The standalone CLI has
    # no authority to bypass ingress, financial drain or release admission.
    # An exact approved combined plan may enter via the legacy command.
    need(args.action=='activate' and args.approve_plan and
         re.fullmatch(HEX,args.approve_plan) and not any(
             (args.review,args.qualification,args.compatibility)),
         'STORAGE_CANONICAL_ADMISSION_QUALIFICATION_REQUIRED')
    import platform_release as platform
    need(args.manifest==platform.INPUT/'storage.json','STORAGE_PLATFORM_MANIFEST')
    return platform.main(['activate','--approve-plan',args.approve_plan])
