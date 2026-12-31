"""Storage transition for deploy.py. Local Docker host only, no implicit build/pull/prune."""
import argparse
import copy
import json
import os
from pathlib import Path
import re
import runpy
import socket
import subprocess

import activation as a
import mail_release as mail

BUILD = ('zoebuild', 'zoebuild-generation-worker', 'zoebuild-private-authority')
AI = ('zoeai', 'interactive', 'generation', 'media', 'research')
R2 = {a.MEDIA_TARGET, a.PUBLISH_TARGET, mail.STORAGE_CREDENTIAL}
URL = 'http://zoestorage:8078'
GATE = 'zoestorage'
need = a.need


def binding(project, services, product, revision):
    need(re.fullmatch('[a-f0-9]{40}', revision), 'STORAGE_REVISION')
    need(re.fullmatch('[a-z0-9][a-z0-9_-]+', project['name']), 'STORAGE_PROJECT')
    refs = set()
    for name in services:
        s = project['services'][name]
        ref = s['image']
        need(re.fullmatch('ghcr.io/jhector1/zoeskoul-' + product + '@sha256:[a-f0-9]{64}', ref)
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


def render(doc):
    """Inputs are approved Compose JSON with absolute bind paths and unexpanded env files."""
    d = copy.deepcopy(doc)
    need(d['branch'] == 'main' and d['protocol'] == 1, 'STORAGE_MAIN_OR_PROTOCOL')
    net = d['network']
    need(re.fullmatch('[a-z0-9][a-z0-9_-]{3,80}', net) and net not in ('bridge','host','none'),
         'STORAGE_NETWORK')
    if d.get('mail'):
        mail.validate(d['mail'])
    tenants = d['mail']['tenants'] if d.get('mail') else []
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
    env['ZOESTORAGE_RECLAMATION_ENABLED']='1'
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
    gateway = binding(g, [GATE], GATE, d['revision'])
    plans = {}
    for mode in ('local','remote'):
        bundle = d[mode]
        remote = mode=='remote'
        rev = d['revision'] if remote else d['previous']
        groups = []
        for product, names, project in [('zoeai',AI,'zoeai'),('zoebuild',BUILD,'zoebuild-web')]:
            p = bundle[product]
            need(p['name']==project, 'STORAGE_CLIENT_PROJECT')
            if remote:
                need('zoestorage' not in p['networks'], 'STORAGE_CLIENT_NETWORK')
                p['networks']['zoestorage']={'external':True,'name':net}
                for name in names:
                    client(p['services'][name], GATE, product, d['keys'][product])
            groups.append(binding(p,names,product,rev))
        need(set(bundle.get('tenants',{}))=={mail.route(t) for t in tenants},'STORAGE_TENANTS')
        for t in tenants:
            p = bundle['tenants'][mail.route(t)]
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
                    if name in ('zoemail','zoemail-archive','zoemail-sync'):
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
    need(set(d['keys'])=={'zoeai','zoebuild'} and len(set(d['keys'].values()))==2,'STORAGE_SECRET_PATH')
    previous=d.get('previousGateway')
    if previous:
        need(re.fullmatch(mail.STORAGE_IMAGE+'[0-9a-f]{64}',previous) and previous!=gateway['ref'],
             'STORAGE_ROLLBACK_IMAGE')
    return dict(plans, previousGateway=previous, gateway=gateway, host=d['host'], network=net, keys=d['keys'],
                namespace=d.get('namespace'))


def signature(plan):
    return a.sha(a.canonical(plan))


def reconcile(c,plan,remote,inventory):
    # First migration can have no previous gateway. All other logical
    # services carry the approved pair even when the old containers stopped.
    retention=runpy.run_path(str(c.retention_source()))
    images,containers=inventory(retention)
    pairs={}
    for current,previous in zip(plan['remote'],plan['local']):
        refs=[current['ref'],previous['ref']]
        if not remote:
            refs.reverse()
        pairs[current['spec']['name']]=refs
    pairs[GATE]=[plan['gateway']['ref']]
    if plan['previousGateway']:
        pairs[GATE].append(plan['previousGateway'])
    reports={}
    for name,refs in pairs.items():
        ids=list(dict.fromkeys(retention['resolve'](images,ref) for ref in refs))
        report=retention['plan'](refs[0].split('@')[0],images,containers,ids[:1],ids[1:],
                                  accepted=True,track_pairs={name:ids})
        # Never prune in the transition. Send extras and shared/stopped
        # dependencies to the existing housekeeper for fresh reconciliation.
        reports[name]={'refs':refs,'ids':ids,'local':report['local_family_versions'],
                       'eligible':report['eligible_count'],'protectedExtras':[
                           row['image_id'] for row in report['images']
                           if row['image_id'] not in ids and row['action']=='keep']}
    return reports


def transition(c, plan, action, engine, path, evidence=None):
    token = signature(plan)
    old = c.read(path) if path.exists() else {}
    need(not old or old['plan']==token, 'STORAGE_UNRECONCILED_PLAN')
    def record(phase, **extra):
        c.atomic(path,dict(plan=token,phase=phase,time=c.now(),**extra))
    engine.preflight(plan)
    engine.retention(c,plan,action=='activate')
    if action=='drain':
        record('stopping')
        for group in reversed(plan['remote']):
            engine.stop(group)
        engine.stop(plan['gateway'])
        engine.stopped(plan)
        record('drained',challenge=os.urandom(24).hex())
        return
    # Any interruption, including a killed process after Docker returned, must
    # re-enter drain and re-review provider uncertainty before retrying.
    need(old.get('phase')=='drained' and action in ('activate','rollback'), 'STORAGE_DRAIN_REQUIRED')
    need(evidence and evidence.get('challenge')==old['challenge'] and evidence.get('plan')==token and
         evidence.get('action')==action and type(evidence.get('unresolved')) is int and evidence['unresolved']==0 and
         re.fullmatch('[0-9a-f]{64}',evidence['reviewSha256']), 'STORAGE_REVIEW_REQUIRED')
    engine.stopped(plan)
    record('applying',action=action,review=evidence['reviewSha256'])
    remote = action=='activate'
    if remote:
        engine.up(plan['gateway'])
        engine.ready(plan)
    for group in plan['remote' if remote else 'local']:
        engine.up(group)
        engine.verify(group,remote)
    record('remote' if remote else 'local', review=evidence['reviewSha256'],
           retained=engine.retention(c,plan,remote))

class Docker:
    def __init__(self,c):
        self.docker = c.c.D
        self.ids = {}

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

    def preflight(self,p):
        need(socket.gethostname()==p['host'], 'STORAGE_HOST')
        self.plan = p
        for g in [p['gateway'],*p['remote'],*p['local']]:
            ref = g['ref']
            image, = json.loads(self.run(['image','inspect',ref]))
            need(ref in image['RepoDigests'] and
                 image['Config']['Labels']['org.opencontainers.image.revision']==g['revision'],
                 'STORAGE_REVISION_MISMATCH')
            self.ids[ref] = image['Id']
        gate = p['gateway']['spec']
        for g in p['local']:
            for name in g['names']:
                for m in g['spec']['services'][name].get('volumes',[]):
                    target=m['target']
                    if target in R2:
                        source=Path(m['source'])
                        mail.protected(source)
                        if target==mail.STORAGE_CREDENTIAL:
                            need(mail.storage_credential_namespace(source)==p['namespace'],'STORAGE_NAMESPACE_DRIFT')
                        else:
                            need(any(v['target']==target and v['source']==str(source)
                                     for v in gate['services'][GATE]['volumes']), 'STORAGE_BUCKET_DRIFT')
        for key,n in gate['networks'].items():
            net, = json.loads(self.run(['network','inspect',n['name']]))
            if key!='private':
                allowed={r['Id'] for (project,_),r in self.inventory(p).items()
                         if project in {GATE,n['name'].removesuffix('-mail_storage')}}
                need(set(net.get('Containers') or {})<=allowed, 'STORAGE_TENANT_PEERS')
            need(net['Driver']=='bridge' and net['Name']==n['name'] and
                 (key=='private' or net['Internal']), 'STORAGE_NETWORK_DRIFT')
        s = gate['services'][GATE]
        for m in s['volumes']:
            path = Path(m['source'])
            mail.protected(path)
            if m['target']==mail.STORAGE_CREDENTIAL:
                need(mail.storage_credential_namespace(path)==p['namespace'],'STORAGE_NAMESPACE_DRIFT')
        env, = s['env_file']
        path = Path(env)
        mail.protected(path,0)
        lines = path.read_text().splitlines()
        for name,key in [('zoebuild','ZOESTORAGE_BUILD_SECRET'),('zoeai','ZOESTORAGE_AI_SECRET')]:
            file = Path(p['keys'][name])
            mail.protected(file,0)
            line, = file.read_text().splitlines()
            need(re.fullmatch(key+'=[a-f0-9]{64}',line) and lines.count(line)==1,'STORAGE_KEY_DRIFT')
        self.inventory(p)

    def retention(self,c,p,remote):
        return reconcile(c,p,remote,lambda r:r['inventory'](self.docker))

    def inventory(self,p):
        allowed = {}
        for group in [p['gateway'],*p['local'],*p['remote']]:
            for name in group['names']:
                allowed.setdefault((group['spec']['name'],name),set()).add(self.ids[group['ref']])
        ids = self.run(['ps','-aq','--no-trunc']).decode().split()
        rows = json.loads(self.run(['container','inspect',*ids])) if ids else []
        found = {}
        for row in rows:
            labels = row['Config'].get('Labels') or {}
            pair = tuple(labels.get('com.docker.compose.'+x) for x in ('project','service'))
            if pair not in allowed:
                need(not any(m['Destination'] in R2 or m.get('Source','').endswith('-r2.json')
                             for m in row['Mounts']) and
                     not any(x.startswith('ZOESTORAGE_') for x in row['Config'].get('Env') or []),
                     'STORAGE_UNKNOWN_CONSUMER')
                continue
            need(pair not in found and row['Image'] in allowed[pair], 'STORAGE_CONTAINER_DRIFT')
            found[pair] = row
        return found

    def stop(self,g):
        self.compose(g,['stop','--timeout','940'])

    def stopped(self,p):
        need(all(r['State']['Status'] in ('exited','created') for r in self.inventory(p).values()),
             'STORAGE_STILL_RUNNING')

    def up(self,g):
        self.compose(g,['up','-d','--no-build','--pull','never','--no-deps','--force-recreate',
                        '--wait','--wait-timeout','180'])

    def verify(self,g,remote):
        rows = self.inventory(self.plan)
        for name in g['names']:
            row = rows[g['spec']['name'],name]
            need(row['State']['Running'] and row['Image']==self.ids[g['ref']], 'STORAGE_CONTAINER')
            env = row['Config']['Env']
            mounts = row['Mounts']
            if name==GATE:
                spec = g['spec']['services'][name]
                need(not row['HostConfig'].get('PortBindings') and row['HostConfig']['ReadonlyRootfs']
                     and {(v['source'],v['target'],False) for v in spec['volumes']}==
                     {(m.get('Source'),m['Destination'],m['RW']) for m in mounts if m['Type']!='tmpfs'}
                     and {v['name'] for v in g['spec']['networks'].values()}==
                     set(row['NetworkSettings']['Networks']), 'STORAGE_GATEWAY_DRIFT')
                continue
            need([x for x in env if x.startswith('ZOESTORAGE_INTERNAL_URL=')]==
                 (['ZOESTORAGE_INTERNAL_URL='+URL] if remote else []),'STORAGE_CLIENT_MODE')
            if name in BUILD and remote:
                need('ZOEBUILD_PUBLICATION_STORAGE_MODE=remote' in env,'STORAGE_PUBLICATION_MODE')
            if name.startswith('zoemail') and remote:
                need('ZOEMAIL_STORAGE_MODE=remote' in env and 'ZOEMAIL_STORAGE_NAMESPACE='+self.plan['namespace'] in env,
                     'STORAGE_MAIL_MODE')
            if remote:
                need(not any(m['Destination'] in R2 or m.get('Source','').endswith('-r2.json') for m in mounts)
                     and not any(re.search('(^AWS_|R2_|ZOESTORAGE_DATABASE)',x.split('=',1)[0]) for x in env),
                     'STORAGE_CLIENT_CREDENTIAL')
                secrets = {x.split('=',1)[0] for x in env if x.startswith('ZOESTORAGE_') and '_SECRET=' in x}
                expected = {'ZOESTORAGE_BUILD_SECRET'} if name in BUILD else {'ZOESTORAGE_AI_SECRET'} if name in AI else set()
                need(secrets==expected,'STORAGE_CLIENT_SECRETS')
                if name in BUILD or name in AI or name in mail.STORAGE_LANES:
                    self.probe(row['Id'],URL)

    def probe(self,cid,url):
        self.run(['exec',cid,'node','-e',
                  "fetch('"+url+"/ready',{signal:AbortSignal.timeout(5000)}).then(r=>process.exit(r.status===204?0:1))"])

    def ready(self,p):
        self.verify(p['gateway'],True)
        self.probe(self.inventory(p)[GATE,GATE]['Id'],'http://127.0.0.1:8078')


def main(c,argv):
    parser = argparse.ArgumentParser(prog='deploy.sh storage')
    parser.add_argument('action',choices=['plan','drain','activate','rollback'])
    parser.add_argument('manifest',type=Path)
    parser.add_argument('--approve-plan')
    parser.add_argument('--review',type=Path)
    args = parser.parse_args(argv)
    if args.action!='plan':
        mail.protected(args.manifest,0)
    plan = render(c.read(args.manifest))
    token = signature(plan)
    if args.action=='plan':
        print('STORAGE_PLAN_SHA256='+token)
        return
    need(os.geteuid()==0 and args.approve_plan==token,'STORAGE_OPERATOR_APPROVAL')
    if args.review:
        mail.protected(args.review,0)
    fd = c.lock(c.BASE/'deployment.lock',storage=True)
    try:
        path = c.BASE/'storage-transition.json'
        transition(c,plan,args.action,Docker(c),path,c.read(args.review) if args.review else None)
        print('STORAGE_PHASE='+c.read(path)['phase'])
    finally:
        os.close(fd)
