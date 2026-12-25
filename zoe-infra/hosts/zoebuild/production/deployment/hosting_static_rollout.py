"""Occupied hosting image migration primitives.
Internal deployment coordinator scope; never an SSH forced command or standalone CLI.
"""
import contextlib
import copy
import hashlib
import json
import os
import re
import stat
import sys
import tempfile

import production_runtime as runtime
from production_runtime import runtime_core, state_io, app_http, require

# Offline serving maintenance primitives. Only an external, durable deployment
# coordinator may call these while the gateway and all publication mutations
# are fenced. They do not change policy, route grants, activation or source.
def _rollout_receipt_bytes(directory):
    runtime.private_dir(directory)
    path=directory/'receipt.json'
    fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_CLOEXEC)
    with os.fdopen(fd,'rb') as f:
        st=os.fstat(f.fileno())
        require(stat.S_ISREG(st.st_mode) and st.st_uid==os.getuid() and stat.S_IMODE(st.st_mode)==0o600 and st.st_nlink==1 and 0<st.st_size<=65536,'HOSTING_ROLLOUT_RECEIPT_FILE')
        raw=f.read(65537)
        require(len(raw)==st.st_size and runtime_core.file_identity(os.fstat(f.fileno()))==runtime_core.file_identity(st),'HOSTING_ROLLOUT_RECEIPT_DRIFT')
    return raw.decode('utf-8')


def _rollout_receipt_replace(directory,before,after):
    require(_rollout_receipt_bytes(directory)==before,'HOSTING_ROLLOUT_RECEIPT_DRIFT')
    fd,tmp=tempfile.mkstemp(prefix='.receipt-rollout-',dir=directory)
    try:
        with os.fdopen(fd,'wb') as f:
            os.fchmod(f.fileno(),0o600);f.write(after.encode('utf-8'));f.flush();os.fsync(f.fileno())
        require(_rollout_receipt_bytes(directory)==before,'HOSTING_ROLLOUT_RECEIPT_DRIFT')
        os.replace(tmp,directory/'receipt.json');runtime_core.sync_directory(directory)
    finally:
        if os.path.lexists(tmp):os.unlink(tmp)
    require(_rollout_receipt_bytes(directory)==after,'HOSTING_ROLLOUT_RECEIPT_POSTCONDITION')


def static_rollout_plan(cfg,parent,d,new_image,new_revision):
    """Bind an occupied release set to two locally
    verified immutable runtime images. No containers or receipts are changed.
    Only active/running and inactive/reclaimed releases are supported.
    """
    import production_route_grants as routes
    require(runtime.read_config()==cfg and bool(cfg['projects']) and new_image!=cfg['image'] and new_revision!=cfg['revision'],'HOSTING_ROLLOUT_POLICY')
    new_cfg=runtime.parse_config({**cfg,'image':new_image,'revision':new_revision})
    old_id=runtime_core.verify_image(d,cfg['image'],cfg['revision'],production=True)
    new_id=runtime_core.verify_image(d,new_image,new_revision,production=True)
    require(old_id!=new_id,'HOSTING_ROLLOUT_IMAGE_UNCHANGED')
    count,candidates=runtime.capacity_inventory(cfg,parent,d);runtime.resource_usage(d,candidates)
    rows=[];has_database=False;expected_names=set();database_grants=[]
    for project,entry in sorted(cfg['projects'].items()):
        root=runtime.private_dir(parent/project)
        require(not os.path.lexists(root/'pending-admission.json'),'HOSTING_ROLLOUT_ADMISSION_PENDING')
        selected=state_io.read_runtime(root,project)
        require(selected['fence']!='0' and selected['intent']==entry['operation'] and selected['activation'] is not None,'HOSTING_ROLLOUT_UNCOMMITTED')
        active=selected['activation']['objectSha256']
        active_receipt=state_io.read_private(runtime.private_dir(root/active)/'receipt.json')
        require(('databaseRuntime' in active_receipt)==entry['databaseRequired'],'HOSTING_ROLLOUT_DATABASE_DENIED')
        route=routes.read(root,entry)
        custom=sorted(route['customHostnames'])
        for host in custom:app_http.request_origin(entry['host'],cfg['publicDomain'],'https://'+host)
        releases=[]
        for directory in sorted(root.iterdir()):
            if not runtime_core.HEX.fullmatch(directory.name):continue
            raw=_rollout_receipt_bytes(directory);receipt=runtime_core.unique_json(raw.encode())
            name=runtime_core.deployment_name(directory.name);life=runtime.read_lifecycle(directory)
            require(receipt.get('projectId')==project and receipt.get('objectSha256')==directory.name and receipt.get('runtimeKind')=='node-server-bundle-v1' and receipt.get('container')==name and receipt.get('hostedOrigin')==app_http.application_origin(entry['host'],cfg['publicDomain']),'HOSTING_ROLLOUT_RECEIPT_IDENTITY')
            database='databaseRuntime' in receipt
            require(database==os.path.lexists(directory/'database-runtime'),'HOSTING_ROLLOUT_DATABASE_DENIED')
            require(receipt.get('image')==cfg['image'] and receipt.get('revision')==cfg['revision'] and receipt.get('imageId')==old_id,'HOSTING_ROLLOUT_RECEIPT_PIN')
            is_active=directory.name==active
            require(not is_active or database==entry['databaseRequired'],'HOSTING_ROLLOUT_DATABASE_DENIED')
            require(life is not None and life['state']==('running' if is_active or database else 'reclaimed') and (name in candidates)==(is_active or database),'HOSTING_ROLLOUT_LIFECYCLE')
            if is_active or database:expected_names.add(name)
            files=runtime.retained_artifact_files(directory,receipt['artifactSha256'])
            runtime_core.verify_retained_release(directory,receipt,files,receipt)
            if is_active:runtime.verify_retained_runtime(cfg,project,root,d,committed_only=True)
            database_pair={}
            if database:
                has_database=True;relay=receipt['databaseRuntime']['relay']
                require(candidates.get(name)==(directory.name,runtime.APP_RESOURCES) and candidates.get(relay)==(directory.name,runtime.RELAY_RESOURCES),'HOSTING_DB_ROLLOUT_PAIR_INVENTORY')
                expected_names.add(relay)
                database_pair={'databasePair':_db_pair_plan(directory,receipt,d,cfg['image'],old_id,is_active)}
                if is_active:
                    db=_db_verify_app(_db_inspect(d,name),directory,receipt,d,cfg['image'],old_id)
                    db.entry=entry;db.wait_retained();_db_probe_readonly(db)
                    import production_runtime_grants as grants
                    grant=grants.read(root,entry)
                    require(grant['phase']=='committed' and route['databaseRequired'] is True and grant['activationToken']==route['activatedAt'] and
                        all(grant[k]==route[k] for k in ('projectId','ownerId','hostname','operationId','fence','deploymentId','sourceVersion','artifactHash','objectSha256','snapshotSha256')) and
                        grants.source_binding(grant)==grants.retained_binding(root,entry),'HOSTING_DB_ROLLOUT_GRANT_BINDING')
                    database_grants.append(grant)
            new_receipt={**receipt,'image':new_image,'revision':new_revision,'imageId':new_id}
            releases.append({'digest':directory.name,'active':is_active,'lifecycle':life,'oldReceipt':raw,'newReceipt':json.dumps(new_receipt,indent=2)+'\n',**database_pair})
        require(sum(x['active'] for x in releases)==1,'HOSTING_ROLLOUT_ACTIVE_RECEIPT')
        rows.append({'project':project,'state':selected,'customHostnames':custom,'releases':releases})
    require(sum(len(x['releases']) for x in rows)==count and set(candidates)==expected_names and runtime.read_config()==cfg,'HOSTING_ROLLOUT_INVENTORY_DRIFT')
    plan={'version':2 if has_database else 1,'oldConfig':copy.deepcopy(cfg),'newConfig':new_cfg,'oldImageId':old_id,'newImageId':new_id,'projects':rows}
    if has_database:plan['databaseCoverage']=_db_coverage(database_grants)
    return plan


# Ordered fields match renewal_control_transition.DATABASE_COVERAGE_FIELDS
# and hostedRenewalCoverage.ts. No lease timestamps or secrets in the plan.
_DB_COVERAGE_FIELDS=('projectId','operationId','sourceOperationId','fence','deploymentId','sourceVersion','artifactHash','objectSha256','snapshotSha256','activationToken','resourceId','allocationId','database','clusterSystemId','ownerId','hostname')

def _db_coverage(grants):
    require(len(grants)<=16 and len({g['projectId'] for g in grants})==len(grants) and all(g['phase']=='committed' and all(g.get(k) is not None for k in _DB_COVERAGE_FIELDS) for g in grants),'HOSTING_DB_ROLLOUT_COVERAGE')
    rows=sorted(grants,key=lambda g:g['projectId'])
    return {'projects':[g['projectId'] for g in rows],'sha256':hashlib.sha256(json.dumps([[g[k] for k in _DB_COVERAGE_FIELDS] for g in rows],sort_keys=True,separators=(',',':')).encode()).hexdigest()}


def static_rollout_digest(plan):
    return hashlib.sha256(json.dumps(plan,sort_keys=True,separators=(',',':'),ensure_ascii=True).encode()).hexdigest()


def _static_rollout_check(plan,parent,d,expected_digest,forward,attempted):
    """Check every release before any mutation, including interrupted rollback.
    Unknown or changed state is never used to infer that a container is safe.
    """
    import production_route_grants as routes
    require(static_rollout_digest(plan)==expected_digest and plan['version'] in (1,2) and (plan['version']==2)==any('databasePair' in r for p in plan['projects'] for r in p['releases']),'HOSTING_ROLLOUT_PLAN_PIN')
    old,new=plan['oldConfig'],plan['newConfig']
    require(old=={**new,'image':old['image'],'revision':old['revision']} and runtime.read_config() in ([old] if forward else [old,new]),'HOSTING_ROLLOUT_POLICY_DRIFT')
    require(runtime_core.verify_image(d,old['image'],old['revision'],production=True)==plan['oldImageId'] and runtime_core.verify_image(d,new['image'],new['revision'],production=True)==plan['newImageId'],'HOSTING_ROLLOUT_IMAGE_DRIFT')
    require({p.name for p in parent.iterdir()}==set(old['projects'])=={p['project'] for p in plan['projects']},'HOSTING_ROLLOUT_PROJECT_DRIFT')
    expected_names=set();all_keys=set();rows=[]
    for project in plan['projects']:
        pid=project['project'];entry=old['projects'][pid];root=runtime.private_dir(parent/pid)
        require(not os.path.lexists(root/'pending-admission.json') and state_io.read_runtime(root,pid)==project['state'],'HOSTING_ROLLOUT_FENCE_DRIFT')
        if forward:require(sorted(routes.read(root,entry)['customHostnames'])==project['customHostnames'],'HOSTING_ROLLOUT_DOMAIN_DRIFT')
        require({p.name for p in root.iterdir() if runtime_core.HEX.fullmatch(p.name)}=={r['digest'] for r in project['releases']},'HOSTING_ROLLOUT_RELEASE_DRIFT')
        require(all(runtime_core.HEX.fullmatch(p.name) or p.name in ('activation.lock','admission.json',state_io.FENCED_MARKER,state_io.FENCED_STATE,'runtime-grants') for p in root.iterdir()),'HOSTING_ROLLOUT_UNKNOWN_STATE')
        for release in project['releases']:
            digest=release['digest'];key=(pid,digest);require(key not in all_keys,'HOSTING_ROLLOUT_DUPLICATE_RELEASE');all_keys.add(key)
            directory=runtime.private_dir(root/digest);raw=_rollout_receipt_bytes(directory)
            a=runtime_core.unique_json(release['oldReceipt'].encode());b=runtime_core.unique_json(release['newReceipt'].encode())
            database='databaseRuntime' in a
            require(database==('databasePair' in release)==os.path.lexists(directory/'database-runtime') and (not release['active'] or database==entry['databaseRequired']) and b=={**a,'image':new['image'],'revision':new['revision'],'imageId':plan['newImageId']} and a['image']==old['image'] and a['revision']==old['revision'] and a['imageId']==plan['oldImageId'],'HOSTING_ROLLOUT_RECEIPT_SCOPE')
            require(raw in ([release['oldReceipt']] if forward or key not in attempted else [release['oldReceipt'],release['newReceipt']]) and runtime.read_lifecycle(directory)==release['lifecycle'],'HOSTING_ROLLOUT_RECEIPT_DRIFT')
            files=runtime.retained_artifact_files(directory,a['artifactSha256']);runtime_core.verify_retained_release(directory,a,files,a)
            name=runtime_core.deployment_name(digest)
            if database:
                expected_names.update(_db_check_pair_scope(directory,a,release['databasePair'],d,plan,expected_digest,pristine=forward or key not in attempted))
                rows.append((project,release,directory,files));continue
            info=runtime.inspect_exact(d,name)
            if info is not None:
                require(release['active'],'HOSTING_ROLLOUT_INACTIVE_CONTAINER')
                allowed=[plan['oldImageId']] if forward or key not in attempted else [plan['oldImageId'],plan['newImageId']]
                require(info['Image'] in allowed and isinstance(info.get('Id'),str) and re.fullmatch(r'[a-f0-9]{64}',info['Id']),'HOSTING_ROLLOUT_CONTAINER_IDENTITY')
                runtime.verify_static_container(info,directory,a,info['Image'])
                require(not any(info['State'].get(k) for k in ('Paused','Restarting','OOMKilled')),'HOSTING_ROLLOUT_CONTAINER_UNSAFE')
                if forward or key not in attempted:require(info['State']['Running'],'HOSTING_ROLLOUT_ACTIVE_STOPPED')
                expected_names.add(name)
            elif release['active']:require(not forward and key in attempted,'HOSTING_ROLLOUT_ACTIVE_MISSING')
            rows.append((project,release,directory,files))
    actual=runtime_core.command(d+['container','ls','-a','--format','{{.Names}}']).stdout.decode().splitlines()
    require(len(actual)==len(expected_names) and set(actual)==expected_names and attempted<=all_keys,'HOSTING_ROLLOUT_CONTAINER_INVENTORY')
    return rows


def execute_static_rollout(plan,expected_digest,base,parent,d,assert_fenced,record,*,restore=False,attempted=(),resume=False):
    """Internal fenced operation, not a standalone deployment command.
    Coordinator must durably record each intent, keep serving stopped and
    publish admission closed until policy+gateway verification is complete.
    Explicit recovery may restore only releases whose intent was journaled.
    Database pairs reconcile each journaled mutation before retrying. A
    recovery caller must supply the exact authorized release-intent keys.
    """
    require(callable(assert_fenced) and callable(record) and type(restore) is bool and type(resume) is bool and not (restore and resume),'HOSTING_ROLLOUT_COORDINATOR_REQUIRED')
    attempted=set(tuple(x) for x in attempted)
    require(restore or resume or not attempted,'HOSTING_ROLLOUT_FORWARD_REPLAY_DENIED')
    require(not resume or plan['version']==2,'HOSTING_ROLLOUT_RESUME_SCOPE')
    assert_fenced()
    require(static_rollout_digest(plan)==expected_digest,'HOSTING_ROLLOUT_PLAN_PIN')
    with runtime.capacity_lock(base):
        if not restore and not resume:
            cfg=plan['oldConfig'];candidate=plan['newConfig']
            require(static_rollout_plan(cfg,parent,d,candidate['image'],candidate['revision'])==plan,'HOSTING_ROLLOUT_PLAN_DRIFT')
        rows=_static_rollout_check(plan,parent,d,expected_digest,not (restore or resume),attempted)
        target=plan['oldConfig' if restore else 'newConfig']
        target_id=plan['oldImageId' if restore else 'newImageId']
        for project,release,directory,files in rows:
            pid=project['project'];digest=release['digest'];key=(pid,digest)
            if restore and key not in attempted:continue
            detail={'projectId':pid,'objectSha256':digest,'restore':restore}
            def guard():
                assert_fenced()
                require(runtime.read_config() in ([plan['oldConfig'],plan['newConfig']] if (restore or resume) else [plan['oldConfig']]) and state_io.read_runtime(directory.parent,pid)==project['state'] and not os.path.lexists(directory.parent/'pending-admission.json') and runtime.read_lifecycle(directory)==release['lifecycle'],'HOSTING_ROLLOUT_FENCE_DRIFT')
            guard();record('static-runtime-release-intent',detail)
            before=_rollout_receipt_bytes(directory);after=release['oldReceipt' if restore else 'newReceipt']
            receipt=runtime_core.unique_json(after.encode())
            allowed=(release['oldReceipt'],release['newReceipt']) if (restore or resume and key in attempted) else (release['oldReceipt'],)
            require(before in allowed,'HOSTING_ROLLOUT_RECEIPT_DRIFT')
            if 'databasePair' in release:
                old,new=({'id':plan['oldImageId'],'image':plan['oldConfig']['image']},{'id':plan['newImageId'],'image':plan['newConfig']['image']})
                execute_database_pair(directory,receipt,release['databasePair'],d,old,new,expected_digest,guard,record,active=release['active'],entry=target['projects'][pid],restore=restore)
                if release['active']:
                    with contextlib.redirect_stdout(sys.stderr):
                        runtime_core.smoke(d,receipt['container'],files,hosted_origin=receipt['hostedOrigin'])
                        for host in project['customHostnames']:runtime_core.smoke(d,receipt['container'],files,hosted_origin='https://'+host)
            elif release['active']:
                name=receipt['container'];info=runtime.inspect_exact(d,name)
                if info is not None:
                    require(info['Image'] in (plan['oldImageId'],plan['newImageId']) and (restore or resume and key in attempted or info['Image']==plan['oldImageId']) and isinstance(info.get('Id'),str) and re.fullmatch(r'[a-f0-9]{64}',info['Id']),'HOSTING_ROLLOUT_CONTAINER_DRIFT')
                    runtime.verify_static_container(info,directory,receipt,info['Image'])
                if info is not None and info['Image']!=target_id:
                    guard();record('static-runtime-container-remove-intent',{**detail,'containerId':info['Id']})
                    runtime_core.command(d+['rm','-f',info['Id']],timeout=60)
                    require(runtime.inspect_exact(d,name) is None,'HOSTING_ROLLOUT_CONTAINER_REMOVE_UNCONFIRMED');info=None
                if info is None:
                    guard();record('static-runtime-container-create-intent',detail)
                    runtime_core.command(d+runtime_core.container_options(name,target['image'],directory/'dist',digest,True,directory/'node_modules',receipt['hostedOrigin']),timeout=60)
                    info=runtime.inspect_exact(d,name)
                elif not info['State']['Running']:
                    guard();record('static-runtime-container-start-intent',{**detail,'containerId':info['Id']})
                    runtime_core.command(d+['start',info['Id']],timeout=60);info=runtime.inspect_exact(d,name)
                require(info is not None and isinstance(info.get('Id'),str) and re.fullmatch(r'[a-f0-9]{64}',info['Id']),'HOSTING_ROLLOUT_CONTAINER_UNCONFIRMED')
                runtime_core.verify_container(info,directory/'dist',digest,target_id,True,directory/'node_modules',receipt['hostedOrigin'])
                with contextlib.redirect_stdout(sys.stderr):
                    runtime_core.smoke(d,name,files,hosted_origin=receipt['hostedOrigin'])
                    if not restore:
                        for host in project['customHostnames']:runtime_core.smoke(d,name,files,hosted_origin='https://'+host)
            else:require(runtime.inspect_exact(d,receipt['container']) is None,'HOSTING_ROLLOUT_INACTIVE_CONTAINER')
            guard()
            if before!=after:
                record('static-runtime-receipt-replace-intent',detail);_rollout_receipt_replace(directory,before,after)
            record('static-runtime-release-completed',detail)
        assert_fenced()
        # Reconcile all exact pins and paths, including reclaimed rollback
        # receipts. Policy stays unchanged until the external coordinator
        # commits the global image/revision selection.
        for project,release,directory,files in rows:
            require(_rollout_receipt_bytes(directory)==release['oldReceipt' if restore else 'newReceipt'],'HOSTING_ROLLOUT_FINAL_RECEIPT')
            receipt=runtime_core.unique_json(_rollout_receipt_bytes(directory).encode())
            if 'databasePair' in release:
                _db_verify_selected_pair(directory,receipt,release['databasePair'],d,target['image'],target_id,expected_digest)
                continue
            info=runtime.inspect_exact(d,receipt['container'])
            if release['active']:runtime_core.verify_container(info,directory/'dist',release['digest'],target_id,True,directory/'node_modules',receipt['hostedOrigin'])
            else:require(info is None,'HOSTING_ROLLOUT_INACTIVE_CONTAINER')
        record('static-runtime-rollout-verified',{'restore':restore,'planSha256':expected_digest})
        return {'planSha256':expected_digest,'restored':restore,'image':target['image'],'revision':target['revision']}


def verify_static_rollout_selected(plan,expected_digest,parent,d,*,restored=False):
    """Post-policy selection proof; no serving or workload-admission change.
    The external coordinator must additionally verify the authenticated
    gateway and public hostname responses before opening publication.
    """
    import production_route_grants as routes
    target=plan['oldConfig' if restored else 'newConfig']
    require(runtime.read_config()==target,'HOSTING_ROLLOUT_POLICY_NOT_SELECTED')
    attempted={(p['project'],r['digest']) for p in plan['projects'] for r in p['releases']}
    rows=_static_rollout_check(plan,parent,d,expected_digest,False,attempted)
    image_id=plan['oldImageId' if restored else 'newImageId']
    for project,release,directory,_ in rows:
        raw=release['oldReceipt' if restored else 'newReceipt']
        require(_rollout_receipt_bytes(directory)==raw,'HOSTING_ROLLOUT_FINAL_RECEIPT')
        receipt=runtime_core.unique_json(raw.encode())
        if 'databasePair' in release:
            _db_verify_selected_pair(directory,receipt,release['databasePair'],d,target['image'],image_id,expected_digest)
        if release['active']:
            root=directory.parent;pid=project['project']
            require(sorted(routes.read(root,target['projects'][pid])['customHostnames'])==project['customHostnames'],'HOSTING_ROLLOUT_DOMAIN_DRIFT')
            info,db=runtime.verify_retained_runtime(target,pid,root,d,committed_only=True)
            require(info['Image']==image_id,'HOSTING_ROLLOUT_FINAL_CONTAINER')
            if 'databasePair' in release:
                require(db is not None,'HOSTING_DB_ROLLOUT_SELECTED_DATABASE')
                _db_probe_readonly(db)
        elif 'databasePair' not in release:require(runtime.inspect_exact(d,receipt['container']) is None,'HOSTING_ROLLOUT_INACTIVE_CONTAINER')
    require(runtime.read_config()==target,'HOSTING_ROLLOUT_POLICY_DRIFT')
    return {'planSha256':expected_digest,'image':target['image'],'revision':target['revision'],'activeProjects':len(plan['projects']),'restored':restored}

# The existing immutable production controller deliberately keeps DATABASE_URL
# only in Docker. The deployment worker must not copy it to a journal, file,
# environment dump or command argument. Stage a stopped Docker replacement
# before touching the old container, and transfer the canonical name only
# after the old process is stopped. A stopped replacement has restart=no and
# cannot consume a second running resource reservation.
_DB_ROLLOUT_LABEL='io.zoebuild.rollout-plan'


def _db_inspect(d,name):
    require(re.fullmatch(r'zoebuild-(?:publish-pilot|db-relay)-[a-f0-9]{24}(?:-rollout-[a-f0-9]{16})?',name),'HOSTING_DB_ROLLOUT_CONTAINER_NAME')
    names=runtime_core.command(d+['container','ls','-a','--filter','name=^/'+name+'$','--format','{{.Names}}']).stdout.decode().splitlines()
    require(names in ([],[name]),'HOSTING_DB_ROLLOUT_CONTAINER_LIST')
    if not names:return None
    rows=runtime_core.unique_json(runtime_core.command(d+['container','inspect',name]).stdout)
    require(isinstance(rows,list) and len(rows)==1 and rows[0]['Name']=='/'+name and re.fullmatch(r'[a-f0-9]{64}',rows[0]['Id']),'HOSTING_DB_ROLLOUT_CONTAINER_INSPECT')
    return rows[0]


def _db_target(directory,receipt):
    import production_runtime_grants as grants
    require(receipt['projectId']==directory.parent.name and receipt['objectSha256']==directory.name and
        receipt['container']==runtime_core.deployment_name(directory.name),'HOSTING_DB_ROLLOUT_RECEIPT_IDENTITY')
    bridge=runtime.private_dir(directory/'database-runtime')
    target=state_io.read_private(bridge/'target.json',200000)
    require(isinstance(target,dict) and set(target)=={'binding','target'},'HOSTING_DB_ROLLOUT_TARGET')
    binding=target['binding'];t=target['target'];metadata=receipt['databaseRuntime']
    require(isinstance(binding,dict) and set(binding)==grants.FIELDS-{'issuedAtMs','expiresAtMs','phase','activationToken','sourceOperationId','fence'} and
        all(binding[x]==receipt[x] for x in ('projectId','objectSha256','snapshotSha256','sourceVersion')) and binding['artifactHash']==receipt['artifactSha256'] and
        isinstance(binding['operationId'],str) and grants.ID.fullmatch(binding['operationId']) and grants.ID.fullmatch(binding['deploymentId']) and grants.ID.fullmatch(binding['ownerId']) and
        isinstance(binding['allocationId'],str) and re.fullmatch(r'[a-f0-9]{32}',binding['allocationId']) and
        binding['database']==grants.derive_database(receipt['projectId'],binding['allocationId']) and
        set(metadata)=={'database','resourceId','allocationId','clusterSystemId','relay','urlSha256'} and
        all(metadata[x]==binding[x] for x in ('database','resourceId','allocationId','clusterSystemId')) and
        metadata['relay']==runtime.database_runtime.name(directory.name) and runtime_core.HEX.fullmatch(metadata['urlSha256']),
        'HOSTING_DB_ROLLOUT_TARGET_BINDING')
    require(isinstance(t,dict) and set(t)=={'host','port','caPem','database','username','purpose','transport'} and
        t['database']==binding['database'] and t['username']==binding['database']+'_r' and
        t['purpose']=='runtime' and t['transport']=='hosted-private-unix','HOSTING_DB_ROLLOUT_TARGET_SCOPE')
    grant_dir=grants.private_directory(grants.directory(directory.parent,False)/binding['operationId'],False)
    return target,grant_dir


def _db_context(directory,receipt,info,d,image,image_id):
    """Reconstruct the canonical app mount and URL from the retained Docker
    configuration. Used for stopped candidates and retained inactive releases;
    the live grant is checked separately for the selected deployment."""
    import io
    target,grant_dir=_db_target(directory,receipt);binding=target['binding'];t=target['target']
    envs=[v[len('DATABASE_URL='):] for v in info['Config']['Env'] if v.startswith('DATABASE_URL=')]
    require(len(envs)==1 and hashlib.sha256(envs[0].encode()).hexdigest()==receipt['databaseRuntime']['urlSha256'],'HOSTING_DB_ROLLOUT_URL_PIN')
    match=re.fullmatch(r'postgresql://'+re.escape(t['username'])+r':([a-f0-9]{64})@localhost:5432/'+re.escape(t['database'])+r'\?host=%2Frun%2Fzoe-app-db%2Fcurrent&sslmode=disable',envs[0])
    require(match is not None,'HOSTING_DB_ROLLOUT_URL_SHAPE')
    # Reuse the existing production handoff parser, without transmitting or
    # persisting a secret. Synthetic historical entry is only used for local
    # immutable config validation, never to grant authority.
    entry={'operation':{'projectId':receipt['projectId'],'operationId':binding['operationId'],'target':{'objectSha256':directory.name},'action':'publish'}}
    handoff={**{k:binding[k] for k in ('resourceId','allocationId','clusterSystemId','database')},**{k:t[k] for k in ('host','port','caPem','username')},'password':match[1]}
    handoff=runtime.database_runtime.read_handoff(io.BytesIO(json.dumps(handoff).encode()+b'\n'),entry)
    db=runtime.database_runtime.DatabaseRuntime(directory.parent,entry,handoff,d,image,image_id)
    require(db.metadata()==receipt['databaseRuntime'],'HOSTING_DB_ROLLOUT_RECEIPT_BINDING')
    return db,grant_dir


def _db_check_state(info):
    require(info is not None and not any(info['State'].get(k) for k in ('Paused','Restarting','OOMKilled','Dead')) and
        type(info['State']['Running']) is bool and re.fullmatch(r'[a-f0-9]{64}',info['Id']),'HOSTING_DB_ROLLOUT_CONTAINER_STATE')
    restart=info['HostConfig']['RestartPolicy']
    require(restart['Name'] in ('no','unless-stopped') and restart.get('MaximumRetryCount',0)==0,'HOSTING_DB_ROLLOUT_RESTART_POLICY')
    return restart['Name']


def _db_verify_app(info,directory,receipt,d,image,image_id):
    """Canonical sandbox verification with an offline relay-mount adapter.
    Does NOT imply a valid DB lease or successful query."""
    from types import SimpleNamespace
    restart=_db_check_state(info)
    db,_=_db_context(directory,receipt,info,d,image,image_id)
    adapter=SimpleNamespace(url=db.url,relay=db.relay,verify=lambda:None)
    checked=copy.deepcopy(info);checked['State']['Running']=True
    runtime_core.verify_container(checked,directory/'dist',directory.name,image_id,restart=='unless-stopped',directory/'node_modules',receipt['hostedOrigin'],adapter)
    require(info['Config'].get('Entrypoint')==['node','--experimental-strip-types','/opt/zoebuild/launch.mjs'] and info['Config'].get('WorkingDir')=='/workspace','HOSTING_DB_ROLLOUT_APP_LAUNCHER')
    return db


def _db_relay_mounts(directory,receipt):
    _,grant=_db_target(directory,receipt)
    source=runtime.database_runtime.SOURCE
    # Match the current canonical immutable installed controller closure.
    for p in (source,source/'hosted_database_relay.mjs',source/'standalonePostgresRelay.ts'):
        st=p.lstat()
        require(p.resolve()==p and st.st_uid==0 and not st.st_mode&0o022,'HOSTING_DB_ROLLOUT_RELAY_CODE')
    from pathlib import Path
    return {'/bridge':(directory/'database-runtime',True),
        '/bridge/.zb-db-upstream':(Path.home()/'.zb-db-upstream',False),
        '/grant':(grant,False),'/code':(source,False)}


def _db_verify_relay(info,directory,receipt,image_id):
    restart=_db_check_state(info)
    c,h=info['Config'],info['HostConfig']
    require(info['Image']==image_id and c['Labels'].get(runtime.database_runtime.SIDE_LABEL)==directory.name and c['User']=='0:0' and
        c.get('Entrypoint')==['node'] and c.get('Cmd')==['--experimental-transform-types','/code/hosted_database_relay.mjs'],
        'HOSTING_DB_ROLLOUT_RELAY_IDENTITY')
    require(h['NetworkMode']=='none' and h['ReadonlyRootfs'] and not h['Privileged'] and 'ALL' in h['CapDrop'] and
        any(v in ('no-new-privileges:true','no-new-privileges=true','no-new-privileges') for v in h['SecurityOpt']) and
        h['Memory']==128*1024**2 and h['MemorySwap']==h['Memory'] and h['NanoCpus']==500000000 and
        h['PidsLimit']==48 and h['Init'] and not h.get('PortBindings') and not h.get('Devices') and not h.get('PublishAllPorts') and
        h.get('Tmpfs')=={'/tmp':'rw,noexec,nosuid,nodev,size=32m,mode=1777'} and not h.get('GroupAdd'),
        'HOSTING_DB_ROLLOUT_RELAY_ISOLATION')
    expected=_db_relay_mounts(directory,receipt)
    mounts=[m for m in info['Mounts'] if m['Type']!='tmpfs']
    def mount_ok(m):
        dest=m['Destination'];want=expected.get(dest)
        if m['Type']!='bind' or want is None or m['RW']!=want[1]:return False
        actual=runtime_core.Path(m['Source']).resolve()
        return runtime.database_runtime.relay_source_compatible(actual,want[0]) if dest=='/code' else actual==want[0]
    require(len(mounts)==len(expected) and set(m['Destination'] for m in mounts)==set(expected) and all(mount_ok(m) for m in mounts),'HOSTING_DB_ROLLOUT_RELAY_MOUNTS')
    return restart


def _db_relay_create_options(directory,receipt,name,image,pin):
    # Equivalent to the canonical DatabaseRuntime.start container options,
    # but reuse the exact already-materialized bridge and grant directories.
    # Do not call start(): it creates a fresh bridge/target.
    args=['create','--pull','never','--name',name,'--label',runtime.database_runtime.SIDE_LABEL+'='+directory.name,
        '--label',_DB_ROLLOUT_LABEL+'='+pin,'--network','none','--read-only','--cap-drop','ALL','--security-opt','no-new-privileges=true',
        '--user','0:0','--memory','128m','--memory-swap','128m','--cpus','0.5','--pids-limit','48','--init','--restart','no',
        '--log-driver','local','--log-opt','max-size=1m','--log-opt','max-file=2','--tmpfs','/tmp:rw,noexec,nosuid,nodev,size=32m,mode=1777','--entrypoint','node']
    for dest,(src,writable) in _db_relay_mounts(directory,receipt).items():
        args+=runtime.database_runtime.mount(src,dest,not writable)
    return args+[image,'--experimental-transform-types','/code/hosted_database_relay.mjs']


def _db_app_create_options(directory,receipt,db,name,image,pin):
    canonical=runtime_core.container_options(name,image,directory/'dist',directory.name,False,directory/'node_modules',receipt['hostedOrigin'],db)
    require(canonical[:2]==['run','-d'] and '--restart' not in canonical and canonical[-1]==image,'HOSTING_DB_ROLLOUT_APP_OPTIONS')
    args=['create','--restart','no','--label',_DB_ROLLOUT_LABEL+'='+pin]+canonical[2:]
    require(db.url not in ''.join(args),'HOSTING_DB_ROLLOUT_SECRET_ARG')
    return args


def _db_pair_plan(directory,receipt,d,image,image_id,active):
    """Nonsecret immutable plan for exactly one existing DB pair."""
    name=receipt['container'];relay=receipt['databaseRuntime']['relay']
    app_info=_db_inspect(d,name);relay_info=_db_inspect(d,relay)
    _db_verify_app(app_info,directory,receipt,d,image,image_id)
    _db_verify_relay(relay_info,directory,receipt,image_id)
    require(app_info['HostConfig']['RestartPolicy']['Name']==relay_info['HostConfig']['RestartPolicy']['Name']=='unless-stopped' and
        (not active or app_info['State']['Running'] and relay_info['State']['Running']),
        'HOSTING_DB_ROLLOUT_PAIR_NOT_READY')
    target,_=_db_target(directory,receipt)
    return {'targetSha256':hashlib.sha256(json.dumps(target,sort_keys=True,separators=(',',':')).encode()).hexdigest(),
        'appId':app_info['Id'],'relayId':relay_info['Id'],'appRunning':app_info['State']['Running'],'relayRunning':relay_info['State']['Running']}


def _db_pair_mutation(d,args,guard,record,detail,*,env=None):
    """An acknowledged intent precedes a Docker write. A lost command reply
    is reconciled by the caller from the exact next container state."""
    import subprocess
    guard();record('database-runtime-mutation-intent',detail)
    try:runtime_core.command(d+args,timeout=60,**({} if env is None else {'env':env}))
    except subprocess.TimeoutExpired:pass
    except RuntimeError as exc:
        # The canonical Docker wrapper uses this fixed, secret-free error.
        # Do not swallow authorization or identity failures.
        if not re.fullmatch(r'Docker operation failed \(exit \d+\)',str(exc)):raise


def _db_select_container(d,name,pin,original_id,image_ids,target_image_id,desired_running,verify,create,guard,record,detail,*,start=True):
    """Resumable canonical-name transfer. The original or the verified stopped
    shadow always retains the app credential. Only exact scoped IDs are mutated.

    A shadow may exist only with this immutable plan's label, restart=no and
    no running process. Reboots cannot start two processes on the same bridge.
    """
    shadow=name+'-rollout-'+pin[:16]
    def inspect(n,staged=False):
        row=_db_inspect(d,n)
        if row is None:return None
        require(row['Image'] in image_ids and (row['Id']==original_id or row['Config']['Labels'].get(_DB_ROLLOUT_LABEL)==pin),'HOSTING_DB_ROLLOUT_CONTAINER_OWNERSHIP')
        restart=_db_check_state(row);verify(row)
        if staged:require(row['Id']!=original_id and row['Config']['Labels'].get(_DB_ROLLOUT_LABEL)==pin and restart=='no' and not row['State']['Running'],'HOSTING_DB_ROLLOUT_SHADOW_STATE')
        return row
    def action(args,kind,cid=None,env=None):
        _db_pair_mutation(d,args,guard,record,{**detail,'action':kind,'name':name,**({} if cid is None else {'containerId':cid})},env=env)
    # Every pass resamples actual state, including an operation that timed out
    # after Docker successfully committed it. No blanket retry of a mutation.
    previous=None;unchanged=0
    for _ in range(40):
        guard();current=inspect(name);candidate=inspect(shadow,True)
        shape=tuple(None if row is None else (row['Id'],row['Image'],row['State']['Running'],row['HostConfig']['RestartPolicy']['Name']) for row in (current,candidate))
        unchanged=unchanged+1 if shape==previous else 0;previous=shape
        require(unchanged<4,'HOSTING_DB_ROLLOUT_DOCKER_NO_PROGRESS')
        if unchanged:__import__('time').sleep(min(2,.25*2**unchanged))
        require(current is not None or candidate is not None,'HOSTING_DB_ROLLOUT_CREDENTIAL_CANDIDATE_MISSING')
        if current is None:
            action(['rename',candidate['Id'],name],'canonical-rename',candidate['Id']);continue
        if current['Image']==target_image_id:
            if candidate is not None:
                # A staged duplicate from an interrupted opposite-direction
                # attempt is never needed once the current credential is proved.
                action(['rm',candidate['Id']],'shadow-remove',candidate['Id']);continue
            if not start:return current
            if current['HostConfig']['RestartPolicy']['Name']!='unless-stopped':
                action(['update','--restart=unless-stopped',current['Id']],'restart-policy-restore',current['Id']);continue
            if desired_running and not current['State']['Running']:
                action(['start',current['Id']],'container-start',current['Id']);continue
            if not desired_running and current['State']['Running']:
                action(['stop','--time','15',current['Id']],'container-stop',current['Id']);continue
            return current
        if candidate is None:
            args,env=create(shadow,current)
            action(args,'shadow-create',env=env);continue
        require(candidate['Image']==target_image_id,'HOSTING_DB_ROLLOUT_SHADOW_WRONG_TARGET')
        if current['HostConfig']['RestartPolicy']['Name']!='no':
            action(['update','--restart=no',current['Id']],'restart-policy-disable',current['Id']);continue
        if current['State']['Running']:
            action(['stop','--time','15',current['Id']],'container-stop',current['Id']);continue
        # Removal is allowed only with a validated stopped replacement.
        action(['rm',current['Id']],'original-remove',current['Id'])
    raise RuntimeError('HOSTING_DB_ROLLOUT_TRANSITION_LIMIT')


# The relay deliberately rejects StartupMessage options, SSL and GSS
# negotiation. Use its exact admitted startup fields and an explicit read-only
# transaction. This is a bounded, fixed-purpose probe, not a general SQL client.
_DB_PROBE_QUERY=b"BEGIN READ ONLY; SET LOCAL statement_timeout = '5000'; SELECT current_database(), current_user, current_setting('transaction_read_only'); ROLLBACK;\0"


def _db_wire_probe(sock,h):
    import base64
    import hmac
    import secrets
    import struct
    import time
    deadline=time.monotonic()+10
    def check(value):
        require(value,'HOSTING_DB_ROLLOUT_SQL_UNCONFIRMED')
    def remaining():
        left=deadline-time.monotonic();check(left>0);sock.settimeout(left)
    def read(n):
        data=bytearray()
        while len(data)<n:
            remaining();part=sock.recv(n-len(data));check(part);data.extend(part)
        return bytes(data)
    def u32(n):return struct.pack('!I',n)
    def send(data):
        remaining();sock.sendall(data)
    def packet(kind,data):send(kind+u32(len(data)+4)+data)
    def message():
        kind=read(1);size=struct.unpack('!I',read(4))[0];check(4<=size<=65536)
        return kind,read(size-4)
    def attrs(value):
        pairs=value.split(b',');check(all(len(p)>=3 and p[1:2]==b'=' for p in pairs))
        result={p[:1]:p[2:] for p in pairs};check(len(result)==len(pairs));return result
    database=h['database'].encode('ascii');user=h['username'].encode('ascii');password=h['password'].encode('ascii')
    check(re.fullmatch(rb'zb_[a-f0-9]{40}',database) and user==database+b'_r' and re.fullmatch(rb'[a-f0-9]{64}',password))
    startup=u32(196608)+b'user\0'+user+b'\0database\0'+database+b'\0client_encoding\0UTF8\0\0'
    send(u32(len(startup)+4)+startup)
    # Passwords are ASCII hex, so SASLprep is the identity. Require SCRAM
    # and verify the server proof before accepting any query result.
    kind,data=message();check(kind==b'R' and data[:4]==u32(10) and b'SCRAM-SHA-256' in data[4:].split(b'\0'))
    nonce=base64.b64encode(secrets.token_bytes(24));first=b'n='+user+b',r='+nonce
    initial=b'n,,'+first
    packet(b'p',b'SCRAM-SHA-256\0'+u32(len(initial))+initial)
    kind,data=message();check(kind==b'R' and data[:4]==u32(11))
    server=data[4:];fields=attrs(server);check(set(fields)=={b'r',b's',b'i'})
    combined=fields[b'r'];check(combined.startswith(nonce) and len(nonce)<len(combined)<=256 and all(33<=c<=126 and c!=44 for c in combined))
    salt=base64.b64decode(fields[b's'],validate=True);check(8<=len(salt)<=128 and re.fullmatch(rb'[0-9]{1,7}',fields[b'i']))
    iterations=int(fields[b'i']);check(4096<=iterations<=1000000)
    salted=hashlib.pbkdf2_hmac('sha256',password,salt,iterations)
    def sign(key,value):return hmac.digest(key,value,'sha256')
    client_key=sign(salted,b'Client Key')
    final=b'c=biws,r='+combined
    auth=first+b','+server+b','+final
    proof=bytes(a^b for a,b in zip(client_key,sign(hashlib.sha256(client_key).digest(),auth)))
    packet(b'p',final+b',p='+base64.b64encode(proof))
    kind,data=message();check(kind==b'R' and data[:4]==u32(12))
    result=attrs(data[4:]);check(set(result)=={b'v'} and hmac.compare_digest(result[b'v'],base64.b64encode(sign(sign(salted,b'Server Key'),auth))))
    check(message()==(b'R',u32(0)))
    for _ in range(128):
        kind,data=message()
        if kind==b'Z':check(data==b'I');break
        check(kind in (b'S',b'K',b'N'))
    else:check(False)
    packet(b'Q',_DB_PROBE_QUERY)
    tags=[];rows=[];description=False
    for _ in range(128):
        kind,data=message()
        if kind==b'Z':
            check(data==b'I' and tags==[b'BEGIN\0',b'SET\0',b'SELECT 1\0',b'ROLLBACK\0'] and description and rows==[(database,user,b'on')]);return
        if kind==b'C':tags.append(data)
        elif kind==b'T':
            check(not description and data[:2]==b'\0\x03');description=True
        elif kind==b'D':
            check(description and not rows and data[:2]==b'\0\x03');pos=2;values=[]
            for _ in range(3):
                check(pos+4<=len(data));size=struct.unpack('!I',data[pos:pos+4])[0];pos+=4
                check(size<=len(data)-pos);values.append(data[pos:pos+size]);pos+=size
            check(pos==len(data));rows.append(tuple(values))
        else:check(kind in (b'N',b'S'))
    check(False)


def _db_probe_readonly(db):
    """Use only the admitted private relay and the runtime role. No host
    package, application code, TCP fallback, caller SQL, or secret output."""
    import socket
    import binascii
    try:
        with contextlib.ExitStack() as stack:
            root=os.open(db.relay,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW|os.O_CLOEXEC);stack.callback(os.close,root)
            target=os.readlink('current',dir_fd=root)
            require(re.fullmatch(r'db-[A-Za-z0-9]{6}',target),'HOSTING_DB_ROLLOUT_SQL_SOCKET')
            fd=os.open(target,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW|os.O_CLOEXEC,dir_fd=root);stack.callback(os.close,fd)
            require(stat.S_ISSOCK(os.stat('.s.PGSQL.5432',dir_fd=fd,follow_symlinks=False).st_mode),'HOSTING_DB_ROLLOUT_SQL_SOCKET')
            sock=stack.enter_context(socket.socket(socket.AF_UNIX,socket.SOCK_STREAM));sock.settimeout(5)
            sock.connect('/proc/self/fd/'+str(fd)+'/.s.PGSQL.5432')
            _db_wire_probe(sock,db.handoff)
    except (OSError,ValueError,KeyError,binascii.Error):
        raise RuntimeError('HOSTING_DB_ROLLOUT_SQL_UNCONFIRMED') from None


def execute_database_pair(directory,receipt,review,d,old,new,pin,guard,record,*,active,entry,restore=False,sql_probe=_db_probe_readonly):
    """Internal credential-preserving DB pair transition. Caller must retain
    independent renewal, a durable plan and the publication/serving fences.

    Reentry after a lost ACK or a host reboot derives progress from Docker
    state. This function alone does NOT authorize a release or owner change.
    """
    require(re.fullmatch(r'[a-f0-9]{64}',pin) and set(review)=={'targetSha256','appId','relayId','appRunning','relayRunning'},'HOSTING_DB_ROLLOUT_PLAN')
    require(type(active) is bool and type(restore) is bool and all(type(review[k]) is bool for k in ('appRunning','relayRunning')) and (not active or review['appRunning'] and review['relayRunning']),'HOSTING_DB_ROLLOUT_PLAN_STATE')
    target,_=_db_target(directory,receipt);target_sha=hashlib.sha256(json.dumps(target,sort_keys=True,separators=(',',':')).encode()).hexdigest()
    require(target_sha==review['targetSha256'],'HOSTING_DB_ROLLOUT_TARGET_DRIFT')
    require(all(isinstance(review[k],str) and re.fullmatch(r'[a-f0-9]{64}',review[k]) for k in ('appId','relayId')) and review['appId']!=review['relayId'],'HOSTING_DB_ROLLOUT_PLAN_IDENTITIES')
    chosen=old if restore else new;by_id={old['id']:old['image'],new['id']:new['image']}
    require(len(by_id)==2,'HOSTING_DB_ROLLOUT_IMAGE_SCOPE')
    detail={'projectId':receipt['projectId'],'objectSha256':directory.name,'restore':restore}
    def fenced():
        guard();observed,_=_db_target(directory,receipt)
        require(hashlib.sha256(json.dumps(observed,sort_keys=True,separators=(',',':')).encode()).hexdigest()==review['targetSha256'],'HOSTING_DB_ROLLOUT_TARGET_DRIFT')
        if active:
            import production_runtime_grants as grants
            import time
            deadline=time.monotonic()+12
            while True:
                try:grant=grants.read(directory.parent,entry);break
                except RuntimeError as exc:
                    if str(exc)!='HOSTING_GRANT_EXPIRED' or time.monotonic()>=deadline:raise
                    time.sleep(.25)
            require(grant['phase']=='committed' and grants.source_binding(grant)==observed['binding'],'HOSTING_DB_ROLLOUT_ACTIVE_GRANT')
    def app_verify(row):return _db_verify_app(row,directory,receipt,d,by_id[row['Image']],row['Image'])
    def relay_verify(row):return _db_verify_relay(row,directory,receipt,row['Image'])
    def app_create(name,row):
        db=app_verify(row);return _db_app_create_options(directory,receipt,db,name,chosen['image'],pin),db.app_env()
    def relay_create(name,row):return _db_relay_create_options(directory,receipt,name,chosen['image'],pin),None
    app_name=receipt['container'];relay_name=receipt['databaseRuntime']['relay']
    def select(name,original,desired,verify,create,*,start=True):
        return _db_select_container(d,name,pin,original,by_id,chosen['id'],desired,verify,create,fenced,record,detail,start=start)
    # Materialize a verified replacement and transfer the canonical app name
    # before touching the relay. The app stays stopped with restart=no while
    # the relay changes, including across a host restart. A resumed run whose
    # app is already running on the target will only stop it if the relay is
    # not already on the target.
    fenced()
    pair_scope={'oldImageId':old['id'],'oldConfig':{'image':old['image']},'newImageId':new['id'],'newConfig':{'image':new['image']}}
    _db_check_pair_scope(directory,receipt,review,d,pair_scope,pin,pristine=False)
    app=select(app_name,review['appId'],review['appRunning'],app_verify,app_create,start=False)
    relay=_db_inspect(d,relay_name)
    relay_shadow=_db_inspect(d,relay_name+'-rollout-'+pin[:16])
    relay_ready=relay is not None and relay['Image']==chosen['id'] and relay_shadow is None and relay['State']['Running']==review['relayRunning'] and relay['HostConfig']['RestartPolicy']['Name']=='unless-stopped'
    if not relay_ready:
        for _ in range(8):
            fenced();app=_db_inspect(d,app_name);require(app is not None and app['Image']==chosen['id'],'HOSTING_DB_ROLLOUT_APP_DRIFT');app_verify(app)
            if app['HostConfig']['RestartPolicy']['Name']!='no':
                _db_pair_mutation(d,['update','--restart=no',app['Id']],fenced,record,{**detail,'name':app_name,'action':'restart-policy-disable','containerId':app['Id']});continue
            if app['State']['Running']:
                _db_pair_mutation(d,['stop','--time','15',app['Id']],fenced,record,{**detail,'name':app_name,'action':'container-stop','containerId':app['Id']});continue
            break
        else:raise RuntimeError('HOSTING_DB_ROLLOUT_APP_STOP_UNCONFIRMED')
    relay=select(relay_name,review['relayId'],review['relayRunning'],relay_verify,relay_create)
    if active:
        app=_db_inspect(d,app_name);app_verify(app)
        db,_=_db_context(directory,receipt,app,d,chosen['image'],chosen['id'])
        # Current authority is the actual admitted operation, not the
        # synthetic historical entry used for offline config reconstruction.
        db.entry=entry;db.wait_retained();fenced();sql_probe(db);fenced()
    app=select(app_name,review['appId'],review['appRunning'],app_verify,app_create)
    fenced()
    if active:
        db=app_verify(app);db.entry=entry;db.wait_retained();sql_probe(db);fenced()
    require(_db_inspect(d,app_name+'-rollout-'+pin[:16]) is None and _db_inspect(d,relay_name+'-rollout-'+pin[:16]) is None,'HOSTING_DB_ROLLOUT_SHADOW_RETAINED')
    return {'appId':app['Id'],'relayId':relay['Id'],'targetImageId':chosen['id'],'databaseQueryVerified':bool(active)}


def _db_check_pair_scope(directory,receipt,review,d,plan,pin,*,pristine):
    target,_=_db_target(directory,receipt)
    require(hashlib.sha256(json.dumps(target,sort_keys=True,separators=(',',':')).encode()).hexdigest()==review['targetSha256'],'HOSTING_DB_ROLLOUT_TARGET_DRIFT')
    images={plan['oldImageId']:plan['oldConfig']['image'],plan['newImageId']:plan['newConfig']['image']}
    names=set()
    for kind,name,id_key,running_key in (('app',receipt['container'],'appId','appRunning'),('relay',receipt['databaseRuntime']['relay'],'relayId','relayRunning')):
        canonical=_db_inspect(d,name);shadow_name=name+'-rollout-'+pin[:16];shadow=_db_inspect(d,shadow_name)
        require(canonical is not None or shadow is not None,'HOSTING_DB_ROLLOUT_PAIR_MISSING')
        if pristine:
            require(canonical is not None and shadow is None and canonical['Id']==review[id_key] and canonical['Image']==plan['oldImageId'] and canonical['State']['Running']==review[running_key] and canonical['HostConfig']['RestartPolicy']['Name']=='unless-stopped','HOSTING_DB_ROLLOUT_PAIR_DRIFT')
        for n,row in ((name,canonical),(shadow_name,shadow)):
            if row is None:continue
            require(row['Image'] in images and (row['Id']==review[id_key] or row['Config']['Labels'].get(_DB_ROLLOUT_LABEL)==pin),'HOSTING_DB_ROLLOUT_CONTAINER_OWNERSHIP')
            if n==shadow_name:require(row['Id']!=review[id_key] and not row['State']['Running'] and row['HostConfig']['RestartPolicy']['Name']=='no','HOSTING_DB_ROLLOUT_SHADOW_STATE')
            if kind=='app':_db_verify_app(row,directory,receipt,d,images[row['Image']],row['Image'])
            else:_db_verify_relay(row,directory,receipt,row['Image'])
            names.add(n)
    return names


def _db_verify_selected_pair(directory,receipt,review,d,image,image_id,pin):
    target,_=_db_target(directory,receipt)
    require(hashlib.sha256(json.dumps(target,sort_keys=True,separators=(',',':')).encode()).hexdigest()==review['targetSha256'],'HOSTING_DB_ROLLOUT_TARGET_DRIFT')
    for kind,name,running_key in (('app',receipt['container'],'appRunning'),('relay',receipt['databaseRuntime']['relay'],'relayRunning')):
        info=_db_inspect(d,name)
        require(info is not None and info['Image']==image_id and info['State']['Running']==review[running_key] and info['HostConfig']['RestartPolicy']['Name']=='unless-stopped' and _db_inspect(d,name+'-rollout-'+pin[:16]) is None,'HOSTING_DB_ROLLOUT_SELECTED_PAIR')
        if kind=='app':_db_verify_app(info,directory,receipt,d,image,image_id)
        else:_db_verify_relay(info,directory,receipt,image_id)
