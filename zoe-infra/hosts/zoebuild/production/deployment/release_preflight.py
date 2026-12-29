#!/usr/bin/env python3
"""Receipt-driven, read-only release preflight; never stage, bind or activate."""
import argparse
import fcntl
import json
import os
from pathlib import Path
import re
import shlex
import stat
import subprocess
import sys

import release_build as build

HERE = Path(__file__).resolve().parent
SCOPES = (
    ('with_signer', 'signer_image', build.SIGNER_IMAGE),
    ('with_web', 'web_image', build.WEB_IMAGE),
    ('with_runner', 'runner_image', build.RUNNER_IMAGE),
    ('with_hosted_runtime', 'hosted_runtime_image', build.HOSTED_RUNTIME_IMAGE),
)
need = build.need


def image_pin(value, repository):
    return isinstance(value, str) and re.fullmatch(re.escape(repository)+r'@sha256:[0-9a-f]{64}', value) is not None


def parse_receipt(raw, revision):
    r = json.loads(raw)
    need(isinstance(r, dict) and r.get('phase') == 'built' and
         r.get('revision') == revision and r.get('branch') == 'main' and
         isinstance(r.get('run_id'), str) and build.RUN.fullmatch(r['run_id']),
         'PREFLIGHT_BUILD_RECEIPT_IDENTITY')
    need(not any(k in r for k in ('accounts_run_id','accounts_candidate','accounts_image')), build.ACCOUNTS_CUTOVER_BLOCKER)
    need(image_pin(r.get('app_image'), build.IMAGE), 'PREFLIGHT_APP_IMAGE_PIN')
    images = {'app_image': r['app_image']}
    flags = []
    for flag, key, repo in SCOPES:
        value = r.get(flag, False)
        need(type(value) is bool and (image_pin(r.get(key), repo) if value else key not in r),
             'PREFLIGHT_BUILD_SCOPE:'+flag)
        flags.append(value)
        if value:
            images[key] = r[key]
    return r['run_id'], flags, images


def private_read(path):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, 'rb') as f:
        s = os.fstat(f.fileno())
        need(stat.S_ISREG(s.st_mode) and s.st_uid == os.getuid() and
             not s.st_mode & 0o077 and 0 < s.st_size <= 65536, 'PREFLIGHT_RECEIPT_FILE')
        raw = f.read(65537)
        need(len(raw) == s.st_size, 'PREFLIGHT_RECEIPT_SIZE')
        return raw


def marker(raw, key):
    # SSH output includes CRLF; exact key, single occurrence, no arbitrary log parsing.
    need(isinstance(raw, bytes) and len(raw) <= 1048576, 'PREFLIGHT_HOST_OUTPUT')
    prefix = key.encode()+b'='
    values = [line[len(prefix):] for line in raw.splitlines() if line.startswith(prefix)]
    need(len(values) == 1, 'PREFLIGHT_HOST_MARKER:'+key)
    return values[0].decode('utf-8')


def baseline(raw):
    need(marker(raw, 'BASELINE_COMMON_APP_IDENTITY') == 'YES' and
         marker(raw, 'PRODUCTION_MUTATED') == 'NO', 'PREFLIGHT_BASELINE_UNCONFIRMED')
    revision, image = marker(raw, 'CURRENT_RELEASE_SHA'), marker(raw, 'CURRENT_APP_IMAGE')
    need(build.SHA.fullmatch(revision) and image_pin(image, build.IMAGE), 'PREFLIGHT_BASELINE_PIN')
    return {'revision': revision, 'image': image}


def hosting_review(raw):
    terminal = b'HOSTING_RESOURCE_PREFLIGHT=PASS NO_PRODUCTION_MUTATIONS=YES'
    lines = raw.splitlines()
    need(lines.count(terminal) == 1, 'PREFLIGHT_HOSTING_UNCONFIRMED')
    resource = json.loads(marker(b'\n'.join(line for line in lines if line != terminal),
                                 'HOSTING_RESOURCE_PREFLIGHT'))
    review = json.loads(marker(raw, 'HOSTING_RUNTIME_ROLLOUT_REVIEW'))
    need(isinstance(resource, dict) and isinstance(review, dict) and
         review.get('activationAuthorized') is False and
         build.SHA.fullmatch(str(review.get('currentRevision'))) and
         image_pin(review.get('currentImage'), build.HOSTED_RUNTIME_IMAGE) and
         type(review.get('emptyExecutorScope')) is bool and
         isinstance(review.get('projects'), list) and
         isinstance(review.get('blockers'), list) and
         all(isinstance(x, str) and re.fullmatch('[A-Z0-9_]+', x) for x in review['blockers']) and
         type(resource.get('projects')) is int and resource['projects'] == len(review['projects']) and
         review['emptyExecutorScope'] == (not review['projects']),
         'PREFLIGHT_HOSTING_REVIEW_SHAPE')
    return resource, review


def collect_hosts():
    import deploy as engine
    import baseline_inventory as inventory
    import hosting_upgrade
    m = engine.manifest(HERE/'release-v1.json')
    args = (m['HOSTS']['web'][1], json.dumps(inventory.project_services(m)))
    cmd = 'sudo /usr/bin/python3 -I -B -c '+shlex.quote((HERE/'baseline_inventory.py').read_text())+' '+' '.join(shlex.quote(x) for x in args)
    web = baseline(engine.status_ssh(m, 'web', cmd, capture=True))
    resource, review = hosting_review(hosting_upgrade.resource_preflight_local(review_rollout=True, capture=True))
    # Automatically run the already-reviewed independent renewal probe for
    # active DB projects. Retained-only DB allocations still require their own
    # reviewed transition. The evidence is informational: it cannot authorize
    # activation or suppression of the DB transition blocker. The canonical
    # preparation path may consume this pin, and must independently recheck it.
    if any(p.get('databaseRequired') is True for p in review['projects']) and review['blockers']==['DATABASE_LEASE_MAINTENANCE_REQUIRED']:
        proof=hosting_upgrade.database_renewal_review_local(expected_review=review)
        resource={**resource,'databaseRenewalCompatibility':proof}
    # A second web inventory brackets the infra observation. This is not a
    # production fence and never authorizes a later write.
    need(baseline(engine.status_ssh(m, 'web', cmd, capture=True)) == web, 'PREFLIGHT_WEB_BASELINE_DRIFT')
    return web, resource, review


def migration_delta(root, before, candidate):
    from application_update import git_migration_inventory
    subprocess.run(['git','merge-base','--is-ancestor',before,candidate],cwd=root,check=True)
    old, new = git_migration_inventory(root,before), git_migration_inventory(root,candidate)
    return {'added':sorted(new.keys()-old.keys()), 'removed':sorted(old.keys()-new.keys()),
            'modified':sorted(k for k in old.keys() & new.keys() if old[k]!=new[k])}


def reviewed_domain_redirect_plan(root,before,candidate,delta):
    from application_update import (DOMAIN_REDIRECT_MIGRATION,git_domain_redirect_migration_plan,
                                    SUPPORT_SESSIONS_MIGRATION,git_support_sessions_migration_plan,
                                    MANAGED_BINARY_SIZE_MIGRATION,git_managed_binary_size_migration_plan,
                                    HOSTED_BUNDLE_IDENTITY_MIGRATION,git_hosted_bundle_identity_migration_plan)
    import application_update as app
    if app.ACCOUNT_STORAGE_MIGRATION in delta['added']:
        need(delta=={'added':[app.ACCOUNT_STORAGE_MIGRATION],'removed':[],'modified':[]},'PREFLIGHT_ACCOUNT_STORAGE_SCOPE')
        subprocess.run(['git','merge-base','--is-ancestor',before,candidate],cwd=root,check=True)
        return app.account_storage_migration_plan(before,candidate,app.git_migration_inventory(root,before),app.git_migration_inventory(root,candidate))
    if HOSTED_BUNDLE_IDENTITY_MIGRATION in delta['added']:
        need(delta=={'added':[HOSTED_BUNDLE_IDENTITY_MIGRATION],'removed':[],'modified':[]},
             'PREFLIGHT_HOSTED_BUNDLE_IDENTITY_MIGRATION_SCOPE')
        return git_hosted_bundle_identity_migration_plan(root,before,candidate)
    if DOMAIN_REDIRECT_MIGRATION in delta['added']:
        need(delta=={'added':[DOMAIN_REDIRECT_MIGRATION],'removed':[],'modified':[]},
             'PREFLIGHT_DOMAIN_REDIRECT_MIGRATION_SCOPE')
        return git_domain_redirect_migration_plan(root,before,candidate)
    if SUPPORT_SESSIONS_MIGRATION in delta['added']:
        need(delta=={'added':[SUPPORT_SESSIONS_MIGRATION],'removed':[],'modified':[]},
             'PREFLIGHT_SUPPORT_SESSIONS_MIGRATION_SCOPE')
        return git_support_sessions_migration_plan(root,before,candidate)
    if MANAGED_BINARY_SIZE_MIGRATION in delta['added']:
        need(delta=={'added':[MANAGED_BINARY_SIZE_MIGRATION],'removed':[],'modified':[]},
             'PREFLIGHT_MANAGED_BINARY_SIZE_MIGRATION_SCOPE')
        return git_managed_binary_size_migration_plan(root,before,candidate)
    return None


def deployment_tooling_path(path):
    permitted={'zoe-infra/production/image_retention.py','zoe-infra/hosts/zoebuild/deploy.sh','zoe-infra/hosts/zoebuild/publish-control/gateway_redirect_transition_test.py'}
    prefix='zoe-infra/hosts/zoebuild/production/deployment/'
    return path in permitted or path.startswith(prefix) and path.endswith(('.py','.md'))


def observation(identity, images, web, resource, hosting, delta, reviewed_plan):
    blockers = []
    if any(delta.values()):
        blockers.append('PLATFORM_MIGRATION_REVIEW_REQUIRED')
    # These are the remaining activation prerequisites, not failed builds.
    # No local inventory or prior review is sufficient to authorize switching.
    if images.get('hosted_runtime_image') != hosting['currentImage']:
        if 'hosted_runtime_image' not in images:
            blockers.append('HOSTED_RUNTIME_CANDIDATE_NOT_BUILT')
        else:
            blockers.extend(hosting['blockers'])
            blockers.append('HOSTED_RUNTIME_COORDINATOR_TRANSITION_REQUIRED')
    blockers.append('CANONICAL_LIVE_PREPARATION_AND_BIND_REQUIRED')
    result = {**identity,'images':images,
              'web_baseline':web,'hosting_resources':resource,'hosting_rollout':hosting,
              'source_migration_delta':delta,'activation_blockers':sorted(set(blockers)),
              'activation_authorized':False}
    if reviewed_plan is not None:
        result['reviewed_source_migration_plan']=reviewed_plan
        # A source plan is not proof of database state, permission, renewal
        # compatibility or gateway activation. The existing guards remain.
        # Use the same reviewed transition policy as rehearsal and activation.
        from application_update import hosted_bundle_identity_plan_matches,requires_redirect_transition
        if hosted_bundle_identity_plan_matches(reviewed_plan):
            result['activation_blockers'].append('HOSTED_BUNDLE_IDENTITY_COORDINATED_TRANSITION_REQUIRED')
        if requires_redirect_transition(reviewed_plan):
            result['activation_blockers'].append('DOMAIN_REDIRECT_COORDINATOR_TRANSITION_REQUIRED')
        result['activation_blockers'].sort()
    return result


def review_release(c, state, *, host_probe=collect_hosts, migrations=migration_delta,
                   migration_review=reviewed_domain_redirect_plan, confirm=build.confirm_build):
    build.check_origin(c)
    revision = build.remote_head(c,'main')
    need(c.git('branch','--show-current') == 'main' and c.git('rev-parse','HEAD') == revision,
         'PREFLIGHT_LOCAL_REMOTE_MAIN_MISMATCH')
    # Permit only new deployment tooling after immutable build. Never stage
    # uncommitted application source or a different deployment manifest.
    paths = c.paths('diff','--name-only','--no-renames','-z','HEAD','--') | c.paths('ls-files','--others','--exclude-standard','-z')
    need(all(deployment_tooling_path(p) for p in paths),'PREFLIGHT_SOURCE_DRIFT')
    raw = private_read(state/(revision+'.json'))
    rid, flags, images = parse_receipt(raw, revision)
    candidate=state/(revision+'.candidate-manifest.json')
    expected=build.candidate_manifest(revision,'main',rid,images,build.sha(raw))
    need(confirm(c,revision,'main',rid,*flags) == images, 'PREFLIGHT_REGISTRY_OR_CI_DRIFT')
    if candidate.exists():
        need(json.loads(private_read(candidate))==expected,'PREFLIGHT_CANDIDATE_MANIFEST_DRIFT')
    else:
        # Existing successful immutable receipts predate this projection.
        build.atomic_receipt(candidate,expected)
    web, resource, hosting = host_probe()
    delta = migrations(c.root, web['revision'], revision)
    reviewed_plan = migration_review(c.root,web['revision'],revision,delta)
    need(build.remote_head(c,'main') == revision and private_read(state/(revision+'.json')) == raw,
         'PREFLIGHT_RELEASE_DRIFT')
    result = observation({'schema':1,'phase':'observed','revision':revision,'branch':'main',
                          'run_id':rid,'build_receipt_sha256':build.sha(raw)},
                         images,web,resource,hosting,delta,reviewed_plan)
    target = state/(revision+'.preflight.json')
    build.atomic_receipt(target,result)
    print('RELEASE_PREFLIGHT_OBSERVATION=PASS')
    print('RELEASE_PREFLIGHT_REVISION='+revision)
    print('RELEASE_PREFLIGHT_RECEIPT='+str(target))
    print('RELEASE_PREFLIGHT_MIGRATION_DELTA='+json.dumps(delta,sort_keys=True))
    if reviewed_plan is not None:
        print('RELEASE_PREFLIGHT_REVIEWED_MIGRATION_PLAN='+json.dumps(reviewed_plan,sort_keys=True))
    print('RELEASE_ACTIVATION_BLOCKERS='+json.dumps(result['activation_blockers']))
    print('RELEASE_STAGED=NO\nPRODUCTION_MUTATED=NO\nPRODUCTION_ACTIVATION_REQUESTED=NO')
    return result



def review_accounts_release(c, state, *, host_probe=collect_hosts, migrations=migration_delta,
                            confirm=build.confirm_build, confirm_accounts=build.confirm_accounts_candidate):
    """Read-only six-image observation. Never emit a legacy activation receipt."""
    build.check_origin(c)
    revision=build.remote_head(c,'main')
    def clean():
        return (c.git('branch','--show-current')=='main' and c.git('rev-parse','HEAD')==revision and
                not c.git('status','--porcelain'))
    need(build.SHA.fullmatch(revision) and clean(),'ACCOUNTS_PREFLIGHT_CLEAN_MAIN')
    receipt=state/(revision+'.json')
    manifest=state/(revision+'.candidate-manifest.json')
    raw=private_read(receipt)
    raw_manifest=private_read(manifest)
    r=json.loads(raw)
    need(isinstance(r,dict) and (set(r)&{'accounts_run_id','accounts_candidate','accounts_image'})==
         {'accounts_run_id','accounts_candidate'},'ACCOUNTS_PREFLIGHT_RECEIPT_SCOPE')
    # Parse the existing five-image subprojection using the canonical parser;
    # only this dedicated read-only function can consume the combined receipt.
    rid,flags,images=parse_receipt(json.dumps({k:v for k,v in r.items() if k not in ('accounts_run_id','accounts_candidate')}),revision)
    need(all(flags) and set(images)==set(build.RELEASE_SERVICES),'ACCOUNTS_PREFLIGHT_COMBINED_SCOPE')
    account_run=r['accounts_run_id']
    need(isinstance(account_run,str) and build.RUN.fullmatch(account_run),'ACCOUNTS_PREFLIGHT_RUN_ID')
    account=confirm_accounts(c,revision,account_run)
    need(account==r['accounts_candidate'],'ACCOUNTS_PREFLIGHT_EVIDENCE_DRIFT')
    expected=build.candidate_manifest(revision,'main',rid,images,build.sha(raw),account)
    need(json.loads(raw_manifest)==expected,'ACCOUNTS_PREFLIGHT_MANIFEST_DRIFT')
    need(confirm(c,revision,'main',rid,*flags)==images,'ACCOUNTS_PREFLIGHT_IMAGE_DRIFT')
    web,resource,hosting=host_probe()
    delta=migrations(c.root,web['revision'],revision)
    # All migration deltas remain explicit blockers; no new migration is
    # approved just because this observation recognizes Accounts.
    need(build.remote_head(c,'main')==revision and clean() and private_read(receipt)==raw and
         private_read(manifest)==raw_manifest,'ACCOUNTS_PREFLIGHT_RELEASE_DRIFT')
    need(confirm_accounts(c,revision,account_run)==account and confirm(c,revision,'main',rid,*flags)==images,
         'ACCOUNTS_PREFLIGHT_EVIDENCE_DRIFT')
    need(build.remote_head(c,'main')==revision and clean() and private_read(receipt)==raw and
         private_read(manifest)==raw_manifest,'ACCOUNTS_PREFLIGHT_RELEASE_DRIFT')
    value=observation({'schema':1,'phase':'accounts-observed','revision':revision,'branch':'main',
                       'run_id':rid,'build_receipt_sha256':build.sha(raw),
                       'candidate_manifest_sha256':build.sha(raw_manifest),'accounts_candidate':account},
                      expected['images'],web,resource,hosting,delta,None)
    value['activation_blockers']=sorted(set(value['activation_blockers'])|{
        build.ACCOUNTS_CUTOVER_BLOCKER,'ACCOUNTS_LIVE_INTEGRATION_REQUIRED',
        'ACCOUNTS_PRIVATE_NETWORK_AND_EDGE_REVIEW_REQUIRED','ACCOUNTS_WEB_SECRET_ROLLBACK_PLAN_REQUIRED'})
    value['legacy_session_policy']='reauthenticate'
    value['runtime_activation_authorized']=False
    target=state/(revision+'.accounts-preflight.json')
    build.atomic_receipt(target,value)
    print('ACCOUNTS_RELEASE_PREFLIGHT=PASS (read-only observation)')
    print('ACCOUNTS_PREFLIGHT_RECEIPT='+str(target))
    print('RELEASE_ACTIVATION_BLOCKERS='+json.dumps(value['activation_blockers']))
    print('RELEASE_STAGED=NO\nPRODUCTION_MUTATED=NO\nPRODUCTION_ACTIVATION_REQUESTED=NO')
    return value


def multi_run_input(c, state, path, *, source=None):
    """Consume a private reviewed receipt; never manufacture a legacy build receipt.

    A subsequent tooling-only commit may consume the review, but the controller
    package must be byte-identical and the reviewed HEAD must be its ancestor.
    The observation records both tooling identities and the original receipt pin.
    """
    import release_candidate_review as review
    source = source or review.source_evidence
    path = Path(path)
    need(path.parent.resolve() == state.resolve(), 'PREFLIGHT_MULTI_RUN_RECEIPT_DIRECTORY')
    raw = private_read(path)
    value = json.loads(raw)
    fields = {'schema','phase','build_revision','tooling_revision','changed_paths','controller',
              'components','retain_shared_web','activation_authorized','production_preflight_completed',
              'descriptor_sha256'}
    need(isinstance(value,dict) and set(value)==fields and value['schema']==1 and
         value['phase']=='multi-run-candidate-reviewed' and value['retain_shared_web'] is True and
         value['activation_authorized'] is False and value['production_preflight_completed'] is False,
         'PREFLIGHT_MULTI_RUN_RECEIPT_SCOPE')
    revision, reviewed = value['build_revision'], value['tooling_revision']
    need(all(isinstance(x,str) and build.SHA.fullmatch(x) for x in (revision,reviewed)) and
         path.name == revision+'.'+reviewed+'.multi-run-candidate.json', 'PREFLIGHT_MULTI_RUN_RECEIPT_IDENTITY')
    need(isinstance(value['descriptor_sha256'],str) and re.fullmatch('[0-9a-f]{64}',value['descriptor_sha256']),
         'PREFLIGHT_MULTI_RUN_DESCRIPTOR_PIN')
    rows=value['components']
    need(isinstance(rows,dict) and set(rows)==set(review.COMPONENTS),'PREFLIGHT_MULTI_RUN_COMPONENT_SCOPE')
    review.descriptor({'schema':1,'revision':revision,'components':{
        k:{'image':r['image'],'run_id':r['run_id']} for k,r in rows.items()}})
    for key, row in rows.items():
        _, workflow, job, steps = review.COMPONENTS[key]
        need(set(row)=={'run_id','image','job','acceptance_steps','workflow','run_log_sha256'} and
             row['workflow']==workflow and row['job']==job and row['acceptance_steps']==list(steps) and
             isinstance(row['run_log_sha256'],str) and re.fullmatch('[0-9a-f]{64}',row['run_log_sha256']),
             'PREFLIGHT_MULTI_RUN_EVIDENCE:'+key)
    current=source(c,revision)
    c.run(['git','merge-base','--is-ancestor',revision,reviewed])
    c.run(['git','merge-base','--is-ancestor',reviewed,current['tooling_revision']])
    reviewed_paths=c.paths('diff','--name-only','--no-renames','-z',revision,reviewed,'--')
    need(value['changed_paths']==sorted(reviewed_paths) and all(
         p==review.CONTROLLER or deployment_tooling_path(p) and '/recovery-evidence/' not in p
         for p in reviewed_paths),'PREFLIGHT_MULTI_RUN_REVIEWED_PATH_DRIFT')
    subsequent=c.paths('diff','--name-only','--no-renames','-z',reviewed,current['tooling_revision'],'--')
    need(all(deployment_tooling_path(p) and '/recovery-evidence/' not in p for p in subsequent),
         'PREFLIGHT_MULTI_RUN_SUBSEQUENT_SCOPE')
    for p in subsequent:
        entry=build.tree_entry(c,current['tooling_revision'],p)
        need(re.fullmatch(rb'100(?:644|755) blob [0-9a-f]{40}\t'+re.escape(p.encode())+rb'\x00',entry),
             'PREFLIGHT_MULTI_RUN_SUBSEQUENT_FILE:'+p)
    need(current['controller']==value['controller'],'PREFLIGHT_MULTI_RUN_CONTROLLER_DRIFT')
    return raw, value, current


def review_multi_run(c,state,path,*,host_probe=collect_hosts,migrations=migration_delta,
                     migration_review=reviewed_domain_redirect_plan,source=None):
    first=multi_run_input(c,state,path,source=source)
    raw,value,current=first
    revision=value['build_revision']
    images={k:r['image'] for k,r in value['components'].items()}
    web, resource, hosting=host_probe()
    delta=migrations(c.root,web['revision'],revision)
    reviewed_plan=migration_review(c.root,web['revision'],revision,delta)
    need(multi_run_input(c,state,path,source=source)==first,'PREFLIGHT_MULTI_RUN_RELEASE_DRIFT')
    # This is deliberately not phase=observed: legacy preparation requires
    # the single-run schema, including shared Web. No synthetic Web receipt.
    identity={'schema':1,'phase':'multi-run-observed','revision':revision,'branch':'main',
              'review_tooling_revision':value['tooling_revision'],'tooling_revision':current['tooling_revision'],
              'candidate_receipt_sha256':build.sha(raw),'components':value['components'],
              'controller':current['controller'],'retain_shared_web':True}
    result=observation(identity,images,web,resource,hosting,delta,reviewed_plan)
    target=state/(revision+'.'+current['tooling_revision']+'.multi-run-preflight.json')
    build.atomic_receipt(target,result)
    print('MULTI_RUN_PREFLIGHT=PASS')
    print('MULTI_RUN_PREFLIGHT_RECEIPT='+str(target))
    print('RELEASE_PREFLIGHT_MIGRATION_DELTA='+json.dumps(delta,sort_keys=True))
    print('RELEASE_ACTIVATION_BLOCKERS='+json.dumps(result['activation_blockers']))
    print('RELEASE_STAGED=NO\nBUILD_DISPATCHED=NO\nPRODUCTION_MUTATED=NO\nACTIVATION_AUTHORIZED=NO')
    return result


def review_coordinated_host(c, state, *, host_probe=None, inventory=None):
    """Local main may be ahead of origin: observation only, before CI or push."""
    import coordinated_host_review as coordinated
    revision = c.git('rev-parse','HEAD')
    def clean():
        return c.git('branch','--show-current')=='main' and not c.git('status','--porcelain') and c.git('rev-parse','HEAD')==revision
    need(build.SHA.fullmatch(revision) and clean(),'COORDINATED_PREFLIGHT_CLEAN_MAIN')
    if inventory is None:
        from application_update import git_migration_inventory
        inventory = git_migration_inventory
    source = inventory(c.root,revision)
    need(coordinated.PAYMENT_MIGRATIONS <= source.keys(),'COORDINATED_SOURCE_MIGRATIONS_MISSING')
    if host_probe is None:
        import deploy as engine
        manifest = engine.manifest(HERE/'release-v1.json')
        cmd = 'sudo /usr/bin/python3 -I -B -c '+shlex.quote((HERE/'coordinated_host_review.py').read_text())+' '+shlex.quote(manifest['HOSTS']['web'][1])+' '+shlex.quote(manifest['PLATFORM_SYSTEM_ID'])
        def host_probe():
            raw = engine.status_ssh(manifest,'web',cmd,capture=True)
            need(marker(raw,'PRODUCTION_MUTATED')=='NO','COORDINATED_HOST_OBSERVATION_UNCONFIRMED')
            return json.loads(marker(raw,'COORDINATED_HOST_OBSERVATION'))
    host = host_probe()
    migration = coordinated.migration_review(host['database'],source)
    need(clean() and inventory(c.root,revision)==source,'COORDINATED_SOURCE_DRIFT')
    result = {'schema':1,'phase':'coordinated-host-observed','revision':revision,'branch':'main',
              'source_migrations':source,'migration_review':migration,'host':host,
              'activation_authorized':False,'activation_blockers':coordinated.blockers(host,migration)}
    target=state/(revision+'.coordinated-host-preflight.json')
    build.atomic_receipt(target,result)
    print('COORDINATED_MIGRATION_REVIEW='+json.dumps(migration,sort_keys=True))
    print('COORDINATED_ACTIVATION_BLOCKERS='+json.dumps(result['activation_blockers']))
    print('COORDINATED_HOST_PREFLIGHT_RECEIPT='+str(target))
    print('COORDINATED_HOST_OBSERVATION=PASS\nPRODUCTION_MUTATED=NO\nPRODUCTION_ACTIVATION_REQUESTED=NO')
    return result


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    modes=parser.add_mutually_exclusive_group()
    modes.add_argument('--multi-run-receipt',type=Path)
    modes.add_argument('--accounts-candidate-review',action='store_true',help='observe the exact six-image candidate; no staging or activation')
    modes.add_argument('--coordinated-host-review',action='store_true',help='read-only pre-build production Accounts/Payment inventory')
    args=parser.parse_args()
    root = Path(subprocess.check_output(['git','rev-parse','--show-toplevel'],text=True).strip()).resolve()
    need(HERE.parents[4] == root,'PREFLIGHT_WRONG_REPOSITORY')
    c = build.Commands(root)
    git_dir = Path(c.git('rev-parse','--git-common-dir'))
    if not git_dir.is_absolute(): git_dir = root/git_dir
    state = git_dir.resolve()/'zoebuild-release-build'
    if args.coordinated_host_review:
        state.mkdir(mode=0o700,exist_ok=True)
    need(state.is_dir() and not state.is_symlink() and state.stat().st_uid == os.getuid() and not state.stat().st_mode & 0o077,
         'PREFLIGHT_BUILD_RECEIPT_DIRECTORY')
    with (state/'lock').open('a') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX | fcntl.LOCK_NB)
        if args.coordinated_host_review: review_coordinated_host(c,state)
        elif args.accounts_candidate_review: review_accounts_release(c,state)
        elif args.multi_run_receipt is None: review_release(c,state)
        else: review_multi_run(c,state,args.multi_run_receipt)


if __name__ == '__main__':
    os.umask(0o077)
    try: main()
    except (RuntimeError,OSError,ValueError,KeyError,TypeError,subprocess.SubprocessError) as exc:
        print('RELEASE_PREFLIGHT_BLOCKED='+ (str(exc) if isinstance(exc,RuntimeError) else type(exc).__name__),file=sys.stderr)
        sys.exit(1)
