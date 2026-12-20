"""Static-only occupied hosting image migration primitives.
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
    """Bind an occupied, exclusively non-database release set to two locally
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
    rows=[]
    for project,entry in sorted(cfg['projects'].items()):
        require(not entry['databaseRequired'],'HOSTING_ROLLOUT_DATABASE_DENIED')
        root=runtime.private_dir(parent/project)
        require(not os.path.lexists(root/'pending-admission.json'),'HOSTING_ROLLOUT_ADMISSION_PENDING')
        selected=state_io.read_runtime(root,project)
        require(selected['fence']!='0' and selected['intent']==entry['operation'] and selected['activation'] is not None,'HOSTING_ROLLOUT_UNCOMMITTED')
        active=selected['activation']['objectSha256']
        route=routes.read(root,entry)
        custom=sorted(route['customHostnames'])
        for host in custom:app_http.request_origin(entry['host'],cfg['publicDomain'],'https://'+host)
        releases=[]
        for directory in sorted(root.iterdir()):
            if not runtime_core.HEX.fullmatch(directory.name):continue
            raw=_rollout_receipt_bytes(directory);receipt=runtime_core.unique_json(raw.encode())
            name=runtime_core.deployment_name(directory.name);life=runtime.read_lifecycle(directory)
            require(receipt.get('projectId')==project and receipt.get('objectSha256')==directory.name and receipt.get('runtimeKind')=='node-server-bundle-v1' and receipt.get('container')==name and receipt.get('hostedOrigin')==app_http.application_origin(entry['host'],cfg['publicDomain']),'HOSTING_ROLLOUT_RECEIPT_IDENTITY')
            require('databaseRuntime' not in receipt and not os.path.lexists(directory/'database-runtime'),'HOSTING_ROLLOUT_DATABASE_DENIED')
            require(receipt.get('image')==cfg['image'] and receipt.get('revision')==cfg['revision'] and receipt.get('imageId')==old_id,'HOSTING_ROLLOUT_RECEIPT_PIN')
            is_active=directory.name==active
            require(life is not None and life['state']==('running' if is_active else 'reclaimed') and (name in candidates)==is_active,'HOSTING_ROLLOUT_LIFECYCLE')
            files=runtime.retained_artifact_files(directory,receipt['artifactSha256'])
            runtime_core.verify_retained_release(directory,receipt,files,receipt)
            if is_active:runtime.verify_retained_runtime(cfg,project,root,d,committed_only=True)
            new_receipt={**receipt,'image':new_image,'revision':new_revision,'imageId':new_id}
            releases.append({'digest':directory.name,'active':is_active,'lifecycle':life,'oldReceipt':raw,'newReceipt':json.dumps(new_receipt,indent=2)+'\n'})
        require(sum(x['active'] for x in releases)==1,'HOSTING_ROLLOUT_ACTIVE_RECEIPT')
        rows.append({'project':project,'state':selected,'customHostnames':custom,'releases':releases})
    require(sum(len(x['releases']) for x in rows)==count and len(candidates)==len(rows) and runtime.read_config()==cfg,'HOSTING_ROLLOUT_INVENTORY_DRIFT')
    return {'version':1,'oldConfig':copy.deepcopy(cfg),'newConfig':new_cfg,'oldImageId':old_id,'newImageId':new_id,'projects':rows}


def static_rollout_digest(plan):
    return hashlib.sha256(json.dumps(plan,sort_keys=True,separators=(',',':'),ensure_ascii=True).encode()).hexdigest()


def _static_rollout_check(plan,parent,d,expected_digest,forward,attempted):
    """Check every release before any mutation, including interrupted rollback.
    Unknown or changed state is never used to infer that a container is safe.
    """
    import production_route_grants as routes
    require(static_rollout_digest(plan)==expected_digest and plan['version']==1,'HOSTING_ROLLOUT_PLAN_PIN')
    old,new=plan['oldConfig'],plan['newConfig']
    require(old=={**new,'image':old['image'],'revision':old['revision']} and runtime.read_config() in ([old] if forward else [old,new]),'HOSTING_ROLLOUT_POLICY_DRIFT')
    require(runtime_core.verify_image(d,old['image'],old['revision'],production=True)==plan['oldImageId'] and runtime_core.verify_image(d,new['image'],new['revision'],production=True)==plan['newImageId'],'HOSTING_ROLLOUT_IMAGE_DRIFT')
    require({p.name for p in parent.iterdir()}==set(old['projects'])=={p['project'] for p in plan['projects']},'HOSTING_ROLLOUT_PROJECT_DRIFT')
    expected_names=set();all_keys=set();rows=[]
    for project in plan['projects']:
        pid=project['project'];entry=old['projects'][pid];root=runtime.private_dir(parent/pid)
        require(not entry['databaseRequired'] and not os.path.lexists(root/'pending-admission.json') and state_io.read_runtime(root,pid)==project['state'],'HOSTING_ROLLOUT_FENCE_DRIFT')
        if forward:require(sorted(routes.read(root,entry)['customHostnames'])==project['customHostnames'],'HOSTING_ROLLOUT_DOMAIN_DRIFT')
        require({p.name for p in root.iterdir() if runtime_core.HEX.fullmatch(p.name)}=={r['digest'] for r in project['releases']},'HOSTING_ROLLOUT_RELEASE_DRIFT')
        require(all(runtime_core.HEX.fullmatch(p.name) or p.name in ('activation.lock','admission.json',state_io.FENCED_MARKER,state_io.FENCED_STATE,'runtime-grants') for p in root.iterdir()),'HOSTING_ROLLOUT_UNKNOWN_STATE')
        for release in project['releases']:
            digest=release['digest'];key=(pid,digest);require(key not in all_keys,'HOSTING_ROLLOUT_DUPLICATE_RELEASE');all_keys.add(key)
            directory=runtime.private_dir(root/digest);raw=_rollout_receipt_bytes(directory)
            a=runtime_core.unique_json(release['oldReceipt'].encode());b=runtime_core.unique_json(release['newReceipt'].encode())
            require('databaseRuntime' not in a and not os.path.lexists(directory/'database-runtime') and b=={**a,'image':new['image'],'revision':new['revision'],'imageId':plan['newImageId']} and a['image']==old['image'] and a['revision']==old['revision'] and a['imageId']==plan['oldImageId'],'HOSTING_ROLLOUT_RECEIPT_SCOPE')
            require(raw in ([release['oldReceipt']] if forward or key not in attempted else [release['oldReceipt'],release['newReceipt']]) and runtime.read_lifecycle(directory)==release['lifecycle'],'HOSTING_ROLLOUT_RECEIPT_DRIFT')
            files=runtime.retained_artifact_files(directory,a['artifactSha256']);runtime_core.verify_retained_release(directory,a,files,a)
            name=runtime_core.deployment_name(digest);info=runtime.inspect_exact(d,name)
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


def execute_static_rollout(plan,expected_digest,base,parent,d,assert_fenced,record,*,restore=False,attempted=()):
    """Internal fenced operation, not a standalone deployment command.
    Coordinator must durably record each intent, keep serving stopped and
    publish admission closed until policy+gateway verification is complete.
    Explicit recovery may restore only releases whose intent was journaled.
    No automatic retries or cleanup of ambiguously identified containers.
    """
    require(callable(assert_fenced) and callable(record) and type(restore) is bool,'HOSTING_ROLLOUT_COORDINATOR_REQUIRED')
    attempted=set(tuple(x) for x in attempted)
    require(restore or not attempted,'HOSTING_ROLLOUT_FORWARD_REPLAY_DENIED')
    assert_fenced()
    require(static_rollout_digest(plan)==expected_digest,'HOSTING_ROLLOUT_PLAN_PIN')
    with runtime.capacity_lock(base):
        if not restore:
            cfg=plan['oldConfig'];candidate=plan['newConfig']
            require(static_rollout_plan(cfg,parent,d,candidate['image'],candidate['revision'])==plan,'HOSTING_ROLLOUT_PLAN_DRIFT')
        rows=_static_rollout_check(plan,parent,d,expected_digest,not restore,attempted)
        target=plan['oldConfig' if restore else 'newConfig']
        target_id=plan['oldImageId' if restore else 'newImageId']
        for project,release,directory,files in rows:
            pid=project['project'];digest=release['digest'];key=(pid,digest)
            if restore and key not in attempted:continue
            detail={'projectId':pid,'objectSha256':digest,'restore':restore}
            def guard():
                assert_fenced()
                require(runtime.read_config() in ([plan['oldConfig'],plan['newConfig']] if restore else [plan['oldConfig']]) and state_io.read_runtime(directory.parent,pid)==project['state'] and not os.path.lexists(directory.parent/'pending-admission.json') and runtime.read_lifecycle(directory)==release['lifecycle'],'HOSTING_ROLLOUT_FENCE_DRIFT')
            guard();record('static-runtime-release-intent',detail)
            before=_rollout_receipt_bytes(directory);after=release['oldReceipt' if restore else 'newReceipt']
            receipt=runtime_core.unique_json(after.encode())
            allowed=(release['oldReceipt'],release['newReceipt']) if restore else (release['oldReceipt'],)
            require(before in allowed,'HOSTING_ROLLOUT_RECEIPT_DRIFT')
            if release['active']:
                name=receipt['container'];info=runtime.inspect_exact(d,name)
                if info is not None:
                    require(info['Image'] in (plan['oldImageId'],plan['newImageId']) and (restore or info['Image']==plan['oldImageId']) and isinstance(info.get('Id'),str) and re.fullmatch(r'[a-f0-9]{64}',info['Id']),'HOSTING_ROLLOUT_CONTAINER_DRIFT')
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
        if release['active']:
            root=directory.parent;pid=project['project']
            require(sorted(routes.read(root,target['projects'][pid])['customHostnames'])==project['customHostnames'],'HOSTING_ROLLOUT_DOMAIN_DRIFT')
            info,_=runtime.verify_retained_runtime(target,pid,root,d,committed_only=True)
            require(info['Image']==image_id,'HOSTING_ROLLOUT_FINAL_CONTAINER')
        else:require(runtime.inspect_exact(d,receipt['container']) is None,'HOSTING_ROLLOUT_INACTIVE_CONTAINER')
    require(runtime.read_config()==target,'HOSTING_ROLLOUT_POLICY_DRIFT')
    return {'planSha256':expected_digest,'image':target['image'],'revision':target['revision'],'activeProjects':len(plan['projects']),'restored':restored}
