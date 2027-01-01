"""Owner-controlled Hosting gate under deploy.py's existing host lock.

No image changes, stopping, replay of provider writes or clock-based recovery.
The immutable plan binds the housekeeper inventory and reviewed peer receipt.
"""
import argparse
import json
import os
from pathlib import Path
import re
import time
import uuid

import release_operator_common as common
import storage_release as storage

need = storage.need
digest = common.digest
HEX = re.compile('[a-f0-9]{64}')
WEB = ['zoebuild-web-'+name+'-1' for name in storage.BUILD]
PRIVATE = ['zoehosting-'+name+'-1' for name in storage.HOSTING]
ALWAYS = [storage.SIGNER, storage.RENEWAL]
SNAPSHOT = """SELECT jsonb_build_object('cluster',(SELECT system_identifier::text FROM pg_control_system()),
 'database',current_database(),'mode',mode,'generation',generation,
 'tickets',coalesce((SELECT jsonb_agg(to_jsonb(t) ORDER BY ticket) FROM public."ZoeHostingAdmission" t),'[]'),
 'schema',(SELECT jsonb_object_agg(migration_name,checksum) FROM public."_prisma_migrations"
           WHERE rolled_back_at IS NULL AND finished_at IS NOT NULL),
 'clean',NOT EXISTS(SELECT FROM public."_prisma_migrations" WHERE rolled_back_at IS NULL AND finished_at IS NULL))
 FROM public."ZoeHostingAuthority" WHERE id=1 AND NOT pg_is_in_recovery()"""


def pending(snapshot, action, target, ticket):
    mode = snapshot['mode']
    need(snapshot['clean'] and snapshot['generation'] > 0, 'HOSTING_SCHEMA_UNCERTAIN')
    if action == 'close':
        need(mode in ('private','embedded') and target=='closed' and ticket is None, 'HOSTING_CLOSE')
    elif action == 'open':
        need(mode=='closed' and target in ('private','embedded') and not snapshot['tickets']
             and ticket is None, 'HOSTING_DRAIN_REQUIRED')
    else:
        need(action=='reconcile' and mode==target=='closed' and str(uuid.UUID(ticket))==ticket
             and len([t for t in snapshot['tickets'] if t['ticket']==ticket])==1, 'HOSTING_EXACT_TICKET')


def transaction(plan):
    """Compare the complete observed gate and tickets while holding the gate lock."""
    s = plan['snapshot']
    action, target, ticket = (plan[k] for k in ('action','target','ticket'))
    pending(s,action,target,ticket)
    def literal(data):
        return "convert_from(decode('"+json.dumps(data,sort_keys=True).encode().hex()+"','hex'),'UTF8')::jsonb"
    command = """UPDATE public."ZoeHostingAdmission" SET "delegationState"='finished'
     WHERE ticket='%s' AND "delegationState"='executing';
     DELETE FROM public."ZoeHostingAdmission" WHERE ticket='%s';
     IF NOT FOUND THEN RAISE EXCEPTION 'HOSTING_MISSING_TICKET'; END IF;""" % (ticket,ticket) if action=='reconcile' else (
         "PERFORM public.hosting_authority_change(%d,'%s','%s');" % (s['generation'],s['mode'],target))
    return f"""BEGIN;
SET LOCAL search_path=pg_catalog,pg_temp;
SET LOCAL lock_timeout='3s';
SET LOCAL timezone='UTC';
DO $host$
BEGIN
 PERFORM public.hosting_authority_lock();
 IF EXISTS (SELECT FROM public."ZoeHostingTransition" WHERE digest='{digest(plan)}') THEN RETURN; END IF;
 IF ({SNAPSHOT}) IS DISTINCT FROM {literal(s)} THEN RAISE EXCEPTION 'HOSTING_PLAN_DRIFT'; END IF;
 {command}
 INSERT INTO public."ZoeHostingTransition"(digest,action,generation,evidence)
 VALUES ('{digest(plan)}','{action}',{s['generation']},{literal(plan)});
END $host$;
COMMIT;"""


def observe(engine, names, document, action):
    ids=engine.run(['ps','-aq','--no-trunc']).decode().split()
    rows=json.loads(engine.run(['container','inspect',*ids]))
    expected=document['instances']
    need(set(expected)==set(names), 'HOSTING_INSTANCE_SET')
    seen={}
    for row in rows:
        name=row['Name'].lstrip('/')
        image=row['Config']['Image']
        if name not in names:
            need(not (row['State']['Running'] and (name in PRIVATE+WEB+ALWAYS or
                 any(row['Image']==x['imageId'] for x in expected.values()) or
                 re.search(r'/zoeskoul-(?:zoehosting|zoebuild)(?:[:@-]|$)',image) or
                 any(v.startswith(('ZOEHOSTING_PROCESS=','ZOEBUILD_HOSTED_FENCED_PRODUCTION=1'))
                     for v in row['Config'].get('Env') or []))), 'HOSTING_UNREVIEWED_WRITER')
            continue
        labels=row['Config']['Labels'] or {}
        actual=dict(container=row['Id'],image=image,imageId=row['Image'],restarts=row['RestartCount'],
                    revision=labels.get('org.opencontainers.image.revision'),
                    config=labels.get('com.docker.compose.config-hash'))
        need(actual==expected[name] and re.fullmatch(r'ghcr\.io/jhector1/zoeskoul-[a-z0-9-]+@sha256:[0-9a-f]{64}',image)
             and HEX.fullmatch(actual['config']) and re.fullmatch('[a-f0-9]{40}',actual['revision'])
             and re.fullmatch('sha256:[a-f0-9]{64}',actual['imageId']), 'HOSTING_IMAGE_DRIFT')
        image_row,=json.loads(engine.run(['image','inspect',image]))
        need(image_row['Id']==actual['imageId'] and image in image_row['RepoDigests']
             and image_row['Config']['Labels']['org.opencontainers.image.revision']==actual['revision'],
             'HOSTING_DIGEST_DRIFT')
        if name in ALWAYS:
            need(storage.healthy(row),'HOSTING_CONTINUITY')
        elif action=='reconcile':
            need(row['State']['Status']=='exited' and not row['State']['Running']
                 and row['HostConfig']['RestartPolicy']['Name']=='no','HOSTING_WRITER_STILL_ENABLED')
        elif action=='open':
            # During closure private /ready deliberately returns 503.
            need(actual['revision']==document['main'] and row['State']['Running']
                 and not any(row['State'].get(k) for k in ('Paused','Restarting','OOMKilled')), 'HOSTING_WRITER_STATE')
            if name in WEB[:2]:
                modes=[v for v in row['Config']['Env'] if v.startswith('ZOEHOSTING_MODE=')]
                need(modes==['ZOEHOSTING_MODE='+document['target']], 'HOSTING_MODE_MISMATCH')
            if name in PRIVATE:
                need(image_row['Config']['Labels'].get('org.zoeskoul.hosting.protocol')=='1','HOSTING_PROTOCOL')
                engine.run(['exec',row['Id'],'node','-e',
                            "fetch('http://127.0.0.1:8079/preflight').then(r=>process.exit(r.status===204?0:1)).catch(()=>process.exit(1))"])
            else:
                need(storage.healthy(row),'HOSTING_SERVICE_UNHEALTHY')
        seen[name]=actual
    need(seen==expected, 'HOSTING_INCOMPLETE_INVENTORY')
    if action=='open':
        # Check the actual connected services. Refuse to expose a gate based
        # only on a manifest, label, or a signed peer snapshot.
        for row in rows:
            name=row['Name'].lstrip('/')
            if name not in PRIVATE+WEB:
                continue
            keys={kv.partition('=')[0] for kv in row['Config']['Env']}
            if name in PRIVATE:
                need(not any(k.startswith(('ZOEBUILD_APP_DB_ADMIN_','ZOEBUILD_APP_DB_RECOVERY_',
                     'ZOEBUILD_SECRET_MASTER_KEY','ZOEBUILD_PREVIEW_AUTHORITY_','ZOEHOSTING_JOURNAL_PASSWORD',
                     'AWS_','STRIPE_','OPENAI_','RUNNER_')) for k in keys),'HOSTING_SECRET_LEAK')
            if document['target']=='private':
                need(('ZOEHOSTING_DELEGATE_SECRET' in keys)==(name in (PRIVATE[1],WEB[2]))
                     and ('ZOEHOSTING_JOURNAL_PASSWORD' in keys)==(name==WEB[2]), 'HOSTING_DELEGATION_SCOPE')
    return seen


def plan(engine,ctx,state,doc,query):
    role,host,config=ctx
    need(role=='web' and host==state['host'] and state['phase']=='remote' and state['pending'] is None
         and state['seal']==doc['storage'] and config['mode']=='enforce', 'HOSTING_DEPLOYMENT_BUSY')
    action,target,ticket=(doc[k] for k in ('action','target','ticket'))
    snapshot=query("SET timezone='UTC';"+SNAPSHOT)
    pending(snapshot,action,target,ticket)
    need(snapshot['database']=='zoeskoul' and snapshot['cluster']==state['current']['config']['cluster']
         and snapshot['generation']==doc['generation'] and digest(snapshot['schema'])==doc['schema']
         and '20270102040000_zoehosting_delegation' in snapshot['schema'], 'HOSTING_CLUSTER_OR_SCHEMA_DRIFT')
    receipts={'verifiedMain','legacyExclusion','ingress','domains','websites','renewal','housekeeper','peerBarrier'}
    if action!='close':
        receipts.update(('drain','journalReview','storageSettlement','rollbackCompatibility'))
        engine.settled(state['current']['config'],True)
    if action=='reconcile':
        receipts.update(('processDeath','externalOutcome','noReplay'))
    need(set(doc)=={'action','target','ticket','generation','storage','main','schema','instances','receipts','expires'}
         and re.fullmatch('[a-f0-9]{40}',doc['main']) and set(doc['receipts'])==receipts
         and all(HEX.fullmatch(v) for v in doc['receipts'].values())
         and len(set(doc['receipts'].values()))==len(receipts)
         and type(doc['expires']) is int and 0<doc['expires']-time.time()<=900, 'HOSTING_PEER_REVIEW')
    names=WEB+ALWAYS+(PRIVATE if target=='private' or action!='open' and any(n in doc['instances'] for n in PRIVATE) else [])
    if action=='open':
        for name in names:
            row=doc['instances'][name]
            need(state['instances'].get(name)==row['container'], 'HOSTING_STORAGE_INSTANCE_DRIFT')
            if name in ALWAYS:
                peer=state['current']['config']['companions'][name]
                need(peer['ref']==row['image'] and peer['revision']==row['revision'], 'HOSTING_COMPANION_DRIFT')
            else:
                pair=state['tracks'][name]
                need(pair['current']==row['image'] and pair['revision']==doc['main'] and
                     pair['current']!=pair['rollback'] and ((pair['rollback'] is None and pair['rollbackRevision'] is None)
                     or (re.fullmatch(re.escape(pair['current'].split('@')[0])+r'@sha256:[0-9a-f]{64}',pair['rollback'])
                         and re.fullmatch('[a-f0-9]{40}',pair['rollbackRevision']))), 'HOSTING_RELEASE_PAIR')
        need((target=='private')==('hostingCandidate' in state['current']['config']), 'HOSTING_ENROLLMENT_REQUIRED')
        if target=='private':
            need(state['tracks'][PRIVATE[0]]==state['tracks'][PRIVATE[1]],'HOSTING_SPLIT_RELEASE')
    observe(engine,names,doc,action)
    return dict(doc,snapshot=snapshot,host=host,housekeeper=digest(config))


def verify_open(engine, review, query):
    """Require the actual reopened generation and private /ready, not preflight.

    A failure after a committed transition is an acceptance failure, not
    permission to replay or reverse the authority change. The enclosing
    rollout must keep its external admission fence until acceptance passes.
    """
    need(review['action']=='open','HOSTING_OPEN_ACCEPTANCE_SCOPE')
    expected=dict(review['snapshot'],mode=review['target'],generation=review['generation']+1)
    def assert_open():
        current=query("SET timezone='UTC';"+SNAPSHOT)
        lanes={'private-api':'zoehosting_api','private-worker':'zoehosting_worker'} if review['target']=='private' else {
            'embedded-web':'zoeskoul_app','embedded-worker':'zoeskoul_app'}
        # New-generation admissions may begin immediately after open, even
        # while external HTTP admission remains closed (background polling).
        # Compare all other fields and reject any legacy-generation ticket.
        need(isinstance(current,dict) and dict(current,tickets=[])==dict(expected,tickets=[]) and
             isinstance(current.get('tickets'),list) and all(
                isinstance(t,dict) and t.get('generation')==expected['generation'] and
                lanes.get(t.get('lane')) is not None and lanes[t['lane']]==t.get('actor')
                for t in current['tickets']), 'HOSTING_OPEN_ACCEPTANCE_DRIFT')
    assert_open()
    if review['target']=='private':
        for name in PRIVATE:
            row=review['instances'][name]
            live,=json.loads(engine.run(['container','inspect',row['container']]))
            need(live['Name']=='/'+name and live['Id']==row['container'] and
                 live['Image']==row['imageId'] and live['Config']['Image']==row['image'] and
                 live['RestartCount']==row['restarts'] and storage.running(live),
                 'HOSTING_OPEN_INSTANCE_DRIFT')
            engine.run(['exec',row['container'],'node','-e',
                        "fetch('http://127.0.0.1:8079/ready',{signal:AbortSignal.timeout(5000)}).then(r=>process.exit(r.status===204?0:1)).catch(()=>process.exit(1))"])
            assert_open()


def attestations(hk,folder,doc,host):
    """Read immutable, protected review evidence. No shell or operator-provided URLs."""
    need(folder.is_dir() and not folder.is_symlink(), 'HOSTING_ATTESTATION_DIRECTORY')
    peer=None
    for name,sha in doc['receipts'].items():
        evidence=hk.engine.safe_json(folder/(name+'.json'))
        need(digest(evidence)==sha and set(evidence)=={'check','web','source','generation','target','ticket',
             'expires','result','evidence','host'} and evidence['check']==name and evidence['web']==host
             and evidence['source']==doc['main'] and evidence['generation']==doc['generation']
             and evidence['target']==doc['target'] and evidence['ticket']==doc['ticket']
             and evidence['expires']==doc['expires'] and evidence['result']=='pass'
             and HEX.fullmatch(evidence['evidence']), 'HOSTING_ATTESTATION_DRIFT')
        if name=='peerBarrier':
            peer=evidence['host']
        else:
            need(evidence['host']==host,'HOSTING_WEB_RECEIPT')
    need(peer and peer!=host and re.fullmatch('[a-zA-Z0-9.-]{1,128}',peer),'HOSTING_INDEPENDENT_PEER')


def main(c,argv):
    parser=argparse.ArgumentParser()
    parser.add_argument('action',choices=['status','plan','apply','receipt'])
    parser.add_argument('--manifest',type=Path)
    parser.add_argument('--sha256')
    parser.add_argument('--evidence',type=Path)
    args=parser.parse_args(argv)
    hk=c.c.host_housekeeper()
    ctx=hk.admission_context()
    need(ctx[0]=='web','HOSTING_WEB_ONLY')
    engine=storage.Docker(c)
    def sql(statement):
        return engine.run(['exec','-i','-u','postgres',storage.DATABASE,'psql','-XwAtq','-v','ON_ERROR_STOP=1',
                          '-d','zoeskoul'],statement.encode()).decode()
    fd=hk.engine.acquire_deployment_lock(c.BASE)
    try:
        if args.action=='status':
            s=json.loads(sql("SET timezone='UTC';"+SNAPSHOT))
            print(json.dumps(dict(s,schema=digest(s['schema'])),sort_keys=True))
            return
        if args.action=='receipt':
            need(HEX.fullmatch(args.sha256),'HOSTING_RECEIPT_SHA')
            print(sql('SELECT row_to_json(t) FROM public."ZoeHostingTransition" t WHERE digest=\'%s\'' % args.sha256) or 'NO_RECEIPT')
            return
        state=storage.load_state(c,c.BASE/'storage-transition.json')
        review=plan(engine,ctx,state,hk.engine.safe_json(args.manifest),lambda s:json.loads(sql(s)))
        need(args.evidence is not None,'HOSTING_RECEIPTS_REQUIRED')
        attestations(hk,args.evidence,review,ctx[1])
        if args.action=='apply':
            need(args.sha256==digest(review) and time.time()<review['expires'] and
                 state==storage.load_state(c,c.BASE/'storage-transition.json'),'HOSTING_REVIEW_CHANGED')
            sql(transaction(review))
            if review['action']=='open':
                verify_open(engine,review,lambda s:json.loads(sql(s)))
        print('HOSTING_'+args.action.upper()+'_SHA256='+digest(review))
    finally:
        os.close(fd)
