"""Reviewed companion-only successor of a completed Storage release.

Use the Storage inventory and journal and the installed Housekeeper admission
adapter. Never turn a normal Storage proposal into a companion change.
"""
import argparse
import copy
import json
import os
from pathlib import Path
import re

import storage_release as storage
import release_operator_common as common

need = storage.need
digest = common.digest
ORDER = (storage.SIGNER, storage.RENEWAL)
COMPONENT = {storage.SIGNER: 'signer_image', storage.RENEWAL: 'app_image'}
HEX = re.compile('[a-f0-9]{64}')


def verify_ci(commands, revision, changes):
    """Run on the review workstation. The host consumes the sealed result."""
    import release_candidate_review as review
    from release_build import WORKFLOW
    source = review.source_evidence(commands, revision)
    result = {}
    for name, change in changes.items():
        row = dict(run_id=change['run_id'], image=change['ref'])
        key = COMPONENT[name]
        need(re.fullmatch(re.escape(review.COMPONENTS[key][0])+r'@sha256:[0-9a-f]{64}', row['image'])
             and re.fullmatch('[1-9][0-9]*', row['run_id']), 'COMPANION_CANDIDATE')
        jobs, raw = review.workflow_evidence(commands, revision, WORKFLOW, row['run_id'])
        result[name] = review.verify_component(key, row, revision, jobs, raw)
        review.verify_registry(commands, row['image'])
    need(source == review.source_evidence(commands, revision), 'COMPANION_SOURCE_DRIFT')
    return dict(source=source, revision=revision, evidence=result)


def successor(state, request):
    """Image-only change. Project, mounts, topology and database stay fixed."""
    need(state['phase']=='remote' and state['pending'] is None and state['seal']==request['fromRelease'],
         'COMPANION_STALE_HEAD')
    current = state['current']
    cfg = current['config']
    changes = request['changes']
    revision = request['revision']
    source=request['ci'].get('source',{})
    controller=source.get('controller',{})
    need(re.fullmatch('[a-f0-9]{40}',source.get('tooling_revision',''))
         and isinstance(source.get('changed_paths'),list) and controller.get('pins')
         and all(HEX.fullmatch(controller.get(field,'')) for field in ('manifest_sha256','bundle_sha256')),
         'COMPANION_SOURCE_RECEIPT')
    need(not cfg.get('qualification') and current['mode']=='remote' and changes and set(changes)<=set(ORDER)
         and re.fullmatch('[0-9a-f]{40}',revision) and request['ci']['revision']==revision
         and set(request['ci']['evidence'])==set(changes), 'COMPANION_SCOPE')
    target = copy.deepcopy(current)
    tracks = copy.deepcopy(state.get('companionTracks',{}))
    for name, change in changes.items():
        prior = cfg['companions'][name]
        repo = prior['ref'].split('@')[0]
        proof = request['ci']['evidence'][name]
        need(re.fullmatch(re.escape(repo)+'@sha256:[a-f0-9]{64}',change['ref'])
             and proof['image']==change['ref']!=prior['ref'] and proof['run_id']==change['run_id']
             and re.fullmatch('[1-9][0-9]*',change['run_id']) and proof.get('workflow')
             and proof.get('acceptance_steps') and HEX.fullmatch(proof['run_log_sha256']) and proof['job']=='images','COMPANION_CI')
        target['config']['companions'][name].update(ref=change['ref'],revision=revision)
        tracks[name]=dict(current=change['ref'],revision=revision,rollback=prior['ref'],rollbackRevision=prior['revision'])
    return target,tracks


def enrollment(name, ref, revision, inventory):
    """A first installation has no prior image. Never admit it as a replacement."""
    need(name in ('zoehosting-zoehosting-1','zoehosting-zoehosting-worker-1') and name not in inventory
         and re.fullmatch(r'ghcr\.io/jhector1/zoeskoul-zoehosting@sha256:[a-f0-9]{64}',ref)
         and re.fullmatch('[a-f0-9]{40}',revision),'HOSTING_ENROLLMENT')
    return dict(current=ref,revision=revision,rollback=None,rollbackRevision=None)


def schema(engine,config):
    engine.settled(config,True)
    sql="""SELECT migration_name,checksum FROM "_prisma_migrations"
           WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL
           AND NOT EXISTS (SELECT FROM "_prisma_migrations" WHERE finished_at IS NULL AND rolled_back_at IS NULL)
           ORDER BY migration_name"""
    rows=engine.run(['exec','-u','postgres',storage.DATABASE,'psql','-XwAtq','-v','ON_ERROR_STOP=1',
                     '-d','zoeskoul','-c',sql]).decode().splitlines()
    need(rows and all(re.fullmatch(r'[A-Za-z0-9_-]+\|[0-9a-f]{64}',s) for s in rows),'COMPANION_SCHEMA')
    return digest(rows)


def group(name,change,ref):
    spec=copy.deepcopy(change['compose'])
    service=name[len('zoebuild-web-'):-2]
    need(spec['name']=='zoebuild-web' and set(spec['services'])=={service},'COMPANION_PROJECT')
    svc=spec['services'][service]
    if svc.get('ports'):
        import coordinated_services as services
        need(name==services.SIGNER and svc['ports']==services.expected_ports(name),
             'COMPANION_PRIVATE_TRANSPORT')
    need(svc['image']==change['ref'] and not any(svc.get(k) for k in
         ('privileged','build','network_mode','pid','ipc','use_api_socket','volumes_from','devices','cap_add'))
         and not any('docker.sock' in str(m) or not isinstance(m,dict) or not m.get('read_only')
                     for m in svc.get('volumes',[])),'COMPANION_PRIVILEGES')
    svc['image']=ref
    return dict(spec=spec,names=[service],ref=ref)


def compose_hash(engine,g):
    spec=g['spec']
    output=engine.run(['compose','--env-file','/dev/null','-p',spec['name'],'-f','-','config','--hash',g['names'][0]],
                      storage.a.canonical(spec).replace(b'$',b'$$')).decode().split()
    need(len(output)==2 and output[0]==g['names'][0] and HEX.fullmatch(output[1]),'COMPANION_CONFIG')
    return output[1]


def plan(hk,ctx,state,req,engine):
    role,host,config=ctx
    target,_=successor(state,req)
    need(role=='web' and state['host']==host,'COMPANION_HOST')
    engine.baseline(state['current'],state['instances'])
    cfg=state['current']['config']
    db=schema(engine,cfg)
    need(req['compatibility']==dict(schema=db,cluster=cfg['cluster'],before=digest(state['current']),
         after=digest(target),protocol=1,retained=sorted(set(state['instances'])-set(req['changes'])),
         passed=True),'COMPANION_COMPATIBILITY')
    baseline,targets,hashes={},[],{}
    for name in ORDER:
        if name not in req['changes']:continue
        change=req['changes'][name]
        peer=cfg['companions'][name]
        row=engine.peers[name]
        old=compose_hash(engine,group(name,change,peer['ref']))
        g=group(name,change,change['ref'])
        hashes[name]=compose_hash(engine,g)
        need(row['Config']['Labels']['com.docker.compose.config-hash']==old and
             row['Config']['Image']==peer['ref'] and storage.healthy(row),'COMPANION_BASELINE')
        baseline[name]=dict(container_id=row['Id'],image=peer['ref'],image_id=row['Image'],
                            revision=peer['revision'],compose_sha256=old)
        targets.append([name,g['spec']['name'],g['names'][0],g['ref'],g['ref'].split('@')[0]])
    return dict(request=digest(req),storage=state['seal'],config=digest(config),schema=db,host=host,
                revision=req['revision'],baseline=baseline,targets=targets,hashes=hashes,instances=state['instances'])


def observe(plan,rows,images,hk,*,engine=None):
    states={}
    for name,ident in plan['instances'].items():
        row=rows.get(name)
        need(row is not None,'COMPANION_MISSING')
        if name not in plan['baseline']:
            need(row['Id']==ident,'COMPANION_RETAINED_DRIFT')
            if (engine is not None and getattr(engine,'closed_hosting',None) is not None
                    and name in {'zoehosting-'+lane+'-1' for lane in storage.HOSTING}):
                need(storage.running(row),'COMPANION_RETAINED_DRIFT')
                engine.preflight_hosting(ident)
            else:
                need(storage.healthy(row,False),'COMPANION_RETAINED_DRIFT')
            continue
        old=plan['baseline'][name]
        ref=next(t[3] for t in plan['targets'] if t[0]==name)
        changed=row['Id']!=ident
        expected=ref if changed else old['image']
        need(row['Config']['Image']==expected and row['Image']==hk.engine.resolve(images,expected)
             and row['Config']['Labels']['com.docker.compose.config-hash']==(
                plan['hashes'][name] if changed else old['compose_sha256']),'COMPANION_LIVE_DRIFT')
        need(storage.healthy(row),'COMPANION_HEALTH_RECOVERY')
        states[name]='candidate' if changed else 'baseline'
    return states


def execute(c,hk,ctx,engine,request,approved,receipt,*,guard=None):
    """Caller holds the canonical deployment lock through the final handoff."""
    role,host,config=ctx
    path=c.BASE/'storage-transition.json'
    state=storage.load_state(c,path)
    journal=c.BASE/('hosting-companions-'+approved+'.json')
    active=hk.engine.pending_release_admission(c.BASE)
    if journal.exists():
        event=hk.engine.safe_json(journal)
        p=event['plan']
    else:
        p=plan(hk,ctx,state,request,engine)
        event=dict(plan=p,attempted=[],admitted=False)
    need(digest(p)==approved and p['request']==digest(request) and p['host']==host and p['config']==digest(config)
         and role=='web' and receipt==dict(plan=approved,drained=sorted(request['changes']),passed=True),
         'COMPANION_APPROVAL_DRIFT')
    owner=dict(kind='hosting-companions',storage_seal=p['storage'],plan_sha256=approved)
    if active:
        need(active['intent']==hk.admission_intent(role,host,config,p['revision'],p['targets'],p['baseline'],owner=owner),
             'COMPANION_FOREIGN_ADMISSION')
    if state.get('companionPlan')==approved:
        engine.baseline(state['current'],state['instances'])
        if active:hk.admission_archive(c.BASE,active,'accepted',state['seal'])
        return
    target,tracks=successor(state,request)
    need(p['schema']==schema(engine,state['current']['config']),'COMPANION_SCHEMA_DRIFT')
    if not event['admitted']:
        need(p==plan(hk,ctx,state,request,engine),'COMPANION_PREPARE_DRIFT')
        c.atomic(journal,event)
        active,_=hk.admission_prepare_and_pull(c.BASE,role,host,config,p['revision'],p['targets'],
                                             p['baseline'],engine.docker,owner=owner)
        event['admitted']=True
        c.atomic(journal,event)
    need(active is not None,'COMPANION_RESERVATION_MISSING')
    def live():
        need(storage.load_state(c,path)==state,'COMPANION_HEAD_DRIFT')
        need(schema(engine,state['current']['config'])==p['schema'],'COMPANION_SCHEMA_DRIFT')
        images,rows=hk.snapshot(engine.docker)
        hk.admission_inventory(active,images,pulled=True)
        hk.controller_candidate_ids(images,{t[3] for t in p['targets']},p['revision'],complete=True)
        return observe(p,rows,images,hk,engine=engine)
    for name,_,_,ref,_ in p['targets']:
        status=live()[name]
        if status=='candidate':
            need(name in event['attempted'],'COMPANION_UNEXPECTED_REPLACEMENT')
            continue
        # Unknown outcome with the original still present needs independent
        # operator reconciliation. Do not replay an uncertain Compose call.
        need(name not in event['attempted'],'COMPANION_DISPATCH_UNCONFIRMED')
        g=group(name,request['changes'][name],ref)
        need(compose_hash(engine,g)==p['hashes'][name],'COMPANION_COMPOSE_DRIFT')
        event['attempted'].append(name)
        c.atomic(journal,event)
        if guard:guard()
        engine.up(g)
        need(live()[name]=='candidate','COMPANION_UNCONFIRMED')
    need(all(v=='candidate' for v in live().values()) and schema(engine,target['config'])==p['schema'],
         'COMPANION_FINAL_DRIFT')
    instances=engine.baseline(target,None)
    # Close the interval between the last snapshot and Storage acceptance.
    images,rows=hk.snapshot(engine.docker)
    need(set(instances)==set(p['instances']) and all(rows[n]['Id']==i for n,i in instances.items())
         and all(v=='candidate' for v in observe(p,rows,images,hk,engine=engine).values()),'COMPANION_FINAL_INVENTORY')
    need(storage.load_state(c,path)==state,'COMPANION_HEAD_DRIFT')
    # Old Storage rollback proposals may not silently downgrade companions.
    # Preserve their original seal and require a separate compatibility review.
    head=storage.save(c,path,state,current=target,instances=instances,companionPlan=approved,
                      companionTracks=tracks,action='hosting-companions')
    hk.admission_archive(c.BASE,active,'accepted',head['seal'])


def main(c,argv):
    parser=argparse.ArgumentParser()
    parser.add_argument('action',choices=['verify-ci','plan','apply'])
    parser.add_argument('manifest',type=Path)
    parser.add_argument('--approve-plan')
    parser.add_argument('--drain',type=Path)
    args=parser.parse_args(argv)
    if args.action=='verify-ci':
        from release_build import Commands
        doc=c.read(args.manifest)
        print(json.dumps(verify_ci(Commands(Path.cwd()),doc['revision'],doc['changes']),sort_keys=True))
        return
    hk=c.c.host_housekeeper()
    ctx=hk.admission_context()
    fd=hk.engine.acquire_deployment_lock(c.BASE)
    try:
        doc=hk.engine.safe_json(args.manifest)
        engine=storage.Docker(c)
        if args.action=='plan':
            result=plan(hk,ctx,storage.load_state(c,c.BASE/'storage-transition.json'),doc,engine)
            print('COMPANION_PLAN_SHA256='+digest(result))
            return
        need(args.approve_plan and HEX.fullmatch(args.approve_plan) and args.drain,'COMPANION_REVIEW')
        execute(c,hk,ctx,engine,doc,args.approve_plan,hk.engine.safe_json(args.drain))
    finally:
        os.close(fd)
