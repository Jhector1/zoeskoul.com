#!/usr/bin/env python3
"""Local-only release build orchestration; no host or billing activation."""
import argparse
from dataclasses import dataclass
import fcntl
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import runpy
import subprocess
import sys
import tempfile
import time

REPO = 'Jhector1/zoeskoul.com'
IMAGE = 'ghcr.io/jhector1/zoeskoul-zoebuild'
SIGNER_IMAGE = IMAGE+'-ingress-signer'
WEB_IMAGE = 'ghcr.io/jhector1/zoeskoul-web'
ACCOUNTS_IMAGE = 'ghcr.io/jhector1/zoeskoul-accounts'
ACCOUNTS_CUTOVER_BLOCKER = 'ACCOUNTS_COORDINATED_ACTIVATION_REQUIRED'
COORDINATED_CANDIDATE_STEP = 'Record coordinated production candidate (build only)'
COORDINATED_CUTOVER_BLOCKER = 'ACCOUNTS_PAYMENT_COORDINATED_ACTIVATION_REQUIRED'
ACCOUNTS_SOURCE_PATHS = (
    'apps/accounts/Dockerfile',
    '.github/workflows/build-images.yml',
    'scripts/ci/smoke-accounts-candidate.sh',
    'scripts/ci/verify-image-build-checks.py',
    'zoe-infra/hosts/web/docker-compose.accounts.yml',
    'zoe-infra/hosts/web/Caddyfile.accounts.fragment',
    'zoe-infra/hosts/web/Caddyfile',
    'zoe-infra/hosts/web/Caddyfile.zoebuild.fragment',
    'zoe-infra/hosts/web/keycloak-logout.staging.json',
    'zoe-infra/hosts/web/keycloak-logout.production.json',
    'zoe-infra/hosts/zoebuild/ingress-signer/signer-core.mjs',
    'packages/app-config/src/accounts.ts',
    'packages/auth-client/src/index.ts',
    'packages/platform-server/src/auth/globalLogout.ts',
    'packages/platform-server/src/auth/providerLogout.ts',
    'apps/accounts/src/app/api/auth/central/logout/complete/route.ts',
    'apps/web/src/lib/auth/buildHandoffStore.ts',
    'apps/zoebuild/src/app/api/auth/handoff/logout/route.ts',
    'apps/zoebuild/src/lib/auth/buildHandoff.ts',
    'packages/app-config/src/accountsEntry.ts',
    'packages/platform-auth/src/index.ts',
    'packages/platform-server/src/auth/accountsExchangeProtocol.ts',
    'packages/platform-server/src/auth/accountsSessionAuthority.ts',
    'packages/platform-server/src/auth/revokeAccountSessions.ts',
    'apps/accounts/src/lib/centralAuth.ts',
    'apps/accounts/src/lib/accountsRequest.ts',
    'apps/accounts/src/app/api/health/route.ts',
    'apps/accounts/src/app/api/auth/[...nextauth]/route.ts',
    'apps/accounts/src/app/api/auth/central/start/route.ts',
    'apps/accounts/src/app/api/auth/central/issue/route.ts',
    'apps/accounts/src/app/api/auth/central/logout/route.ts',
    'apps/web/src/lib/auth.ts',
    'apps/web/src/proxy.ts',
    'apps/web/src/app/(public)/[locale]/(generalZone)/authenticate/page.tsx',
    'apps/web/src/app/api/auth/[...nextauth]/route.ts',
    'apps/web/src/app/api/auth/accounts-entry/route.ts',
    'apps/web/src/app/api/auth/accounts-session/exchange/route.ts',
    'apps/web/src/app/api/auth/build-handoff/issue/route.ts',
    'apps/web/src/app/api/auth/build-handoff/revoke/route.ts',
    'apps/web/src/app/api/auth/logout/route.ts',
)
RUNNER_IMAGE = 'ghcr.io/jhector1/zoeskoul-runner'
HOSTED_RUNTIME_IMAGE = 'ghcr.io/jhector1/zoeskoul-publish-pilot'
HOSTED_RUNTIME_JOB = 'hosted-runtime / build'
HOSTED_RUNTIME_BUILD_STEP = 'Build immutable hosted runtime locally on GitHub'
HOSTED_RUNTIME_TEST_STEP = 'Test artifact policy and real isolated Node execution'
HOSTED_RUNTIME_PUBLISH_STEP = 'Publish tested candidate (no prod tags or deployment)'
RUNNER_DISK_STEP = 'Test Linux disk accounting inside the built image'
RUNNER_PUBLISH_STEP = 'Publish tested Runner and record digest'
WORKFLOW = 'build-zoebuild-image.yml'
SHA = re.compile(r'[0-9a-f]{40}')
HEX = re.compile(r'[0-9a-f]{64}')
RUN = re.compile(r'[1-9][0-9]*')
APP_STEP = 'Build ZoeBuild app (immutable SHA tag only)'
SIGNER_STEP = 'Build signer (immutable SHA tag only)'
WEB_STEP = 'Build shared Web (immutable SHA tag only)'
RUN_FIELDS = 'databaseId,headSha,headBranch,event,status,conclusion,url'

# Single image-to-service registry shared by the build and deployment plans.
# The host coordinator still owns the canonical dependency/activation order.
RELEASE_SERVICES = {
    'app_image': ('zoebuild','zoebuild-generation-worker','zoebuild-private-authority'),
    'signer_image': ('zoebuild-ingress-signer',),
    'web_image': ('zoeskoul-web',),
    'runner_image': ('runner',),
    'hosted_runtime_image': ('occupied-hosted-runtime',),
}


def candidate_manifest(revision, branch, run_id, images, receipt_sha256, accounts=None):
    need(set(images)<=set(RELEASE_SERVICES) and 'app_image' in images,'RELEASE_MANIFEST_COMPONENT_SCOPE')
    result = {'schema':1,'phase':'built','revision':revision,'branch':branch,'run_id':run_id,
              'build_receipt_sha256':receipt_sha256,'images':dict(images),
              'services':[{'image_key':key,'image':images[key],'services':list(RELEASE_SERVICES[key])}
                          for key in RELEASE_SERVICES if key in images],
              'activation_authorized':False}
    # Candidate admission is deliberately wider than activation admission.
    # Do not widen RELEASE_SERVICES until the coordinator understands Accounts.
    if accounts is not None:
        need(set(images)==set(RELEASE_SERVICES) and branch=='main' and accounts['revision']==revision and
             re.fullmatch(re.escape(ACCOUNTS_IMAGE)+r'@sha256:[a-f0-9]{64}',accounts['image']) and
             accounts.get('activation_authorized') is False and accounts.get('oauth_authority') is False, 'ACCOUNTS_MANIFEST_SCOPE')
        result['images']['accounts_image']=accounts['image']
        result['services'].append({'image_key':'accounts_image','image':accounts['image'],'services':['zoeskoul-accounts']})
        result['accounts_candidate']=accounts
        result['activation_blockers']=[ACCOUNTS_CUTOVER_BLOCKER]
    return result



def need(ok, code):
    if not ok:
        raise RuntimeError(code)


def sha(data):
    return hashlib.sha256(data).hexdigest()


@dataclass(frozen=True)
class DeletedFile:
    base_digest: str


def parse_manifest(raw, expected):
    need(HEX.fullmatch(expected) and sha(raw) == expected, 'RELEASE_MANIFEST_SHA_MISMATCH')
    entries = {}
    for line in raw.decode('utf-8').splitlines():
        match = re.fullmatch(r'(DELETE )?([0-9a-f]{64})  (.+)', line)
        need(match is not None, 'RELEASE_MANIFEST_LINE')
        deletion, digest, name = match.groups()
        path = PurePosixPath(name)
        need(not path.is_absolute() and name == path.as_posix() and name not in ('.', '..')
             and not any(p.lower() in ('.git', '..') for p in path.parts)
             and '\\' not in name and name not in entries, 'RELEASE_MANIFEST_PATH')
        entries[name] = DeletedFile(digest) if deletion else digest
    need(bool(entries), 'RELEASE_MANIFEST_EMPTY')
    return entries


def verify_files(root, entries):
    for name, digest in entries.items():
        path = root / name
        if isinstance(digest, DeletedFile):
            need(not os.path.lexists(path) and path.resolve() == path and
                 not any(parent.is_symlink() for parent in path.parents if parent != root and root in parent.parents),
                 'RELEASE_DELETION_NOT_ABSENT: '+name)
            continue
        need(path.is_file() and path.resolve() == path and not path.is_symlink(), 'RELEASE_FILE_MISSING_OR_SYMLINK: '+name)
        need(sha(path.read_bytes()) == digest, 'RELEASE_SOURCE_DRIFT: '+name)
    print(f'FULL_ACCEPTED_SOURCE={len(entries)}/{len(entries)} PASS', flush=True)


class Commands:
    def __init__(self, root):
        self.root = root

    def run(self, args, *, capture=False, data=None):
        return subprocess.run(args, cwd=self.root, input=data, check=True,
                              stdout=subprocess.PIPE if capture else None).stdout

    def git(self, *args):
        return self.run(['git', *args], capture=True).decode().strip()

    def gh(self, *args, capture=False):
        return self.run(['gh', *args, '--repo', REPO], capture=capture)

    def paths(self, *args):
        return set(self.run(['git', *args], capture=True).decode().split('\0')) - {''}


def tree_entry(c, revision, name):
    return c.run(['git', '--literal-pathspecs', 'ls-tree', '-z', '--full-tree', revision, '--', name], capture=True)


def verify_deletion_base(c, base, name, deletion):
    entry = tree_entry(c, base, name)
    need(re.fullmatch(rb'100(?:644|755) blob [0-9a-f]{40}\t'+re.escape(name.encode())+rb'\x00', entry) is not None,
         'RELEASE_DELETION_BASE_NOT_REGULAR_FILE: '+name)
    need(sha(c.run(['git', 'show', base+':'+name], capture=True)) == deletion.base_digest,
         'RELEASE_DELETION_BASE_DRIFT: '+name)


def accepted_commit(c, base, branch, entries, message):
    need(SHA.fullmatch(base) and c.git('rev-parse', 'HEAD') == base, 'RELEASE_BASE_MISMATCH')
    need(c.git('branch', '--show-current') == branch, 'RELEASE_BRANCH_MISMATCH')
    verify_files(c.root, entries)
    changed = c.paths('diff', '--name-only', '--no-renames', '-z', 'HEAD', '--') | c.paths('ls-files', '--others', '--exclude-standard', '-z')
    need(bool(changed), 'RELEASE_NO_CHANGES')
    for name, digest in entries.items():
        if isinstance(digest, DeletedFile):
            need(name in changed, 'RELEASE_DELETION_NOT_CHANGED: '+name)
            verify_deletion_base(c, base, name, digest)
    need(changed <= entries.keys(), 'RELEASE_UNREVIEWED_PATHS: '+', '.join(sorted(changed - entries.keys())))
    need(c.paths('diff', '--cached', '--name-only', '--no-renames', '-z', 'HEAD', '--') <= changed, 'RELEASE_UNREVIEWED_STAGED_PATHS')
    # An already-staged deletion has no index entry; git add on that
    # absent path would fail. The exact staged and committed scopes are
    # still checked below for every reviewed change.
    stage_paths = [name for name in sorted(changed) if not isinstance(entries[name], DeletedFile)
                   or c.run(['git', '--literal-pathspecs', 'ls-files', '--stage', '-z', '--', name], capture=True)]
    if stage_paths:
        c.run(['git', '--literal-pathspecs', 'add', '--pathspec-from-file=-', '--pathspec-file-nul'],
              data=('\0'.join(stage_paths)+'\0').encode())
    need(c.paths('diff', '--cached', '--name-only', '--no-renames', '-z', 'HEAD', '--') == changed, 'RELEASE_STAGED_DRIFT')
    c.run(['git', 'diff', '--cached', '--check'])
    c.run(['git', 'diff', '--cached', '--stat'])
    # Verify the staged blobs, not only working-tree contents (Git filters and
    # commit hooks must not silently substitute accepted bytes).
    for name in sorted(changed):
        if isinstance(entries[name], DeletedFile):
            need(not c.run(['git', '--literal-pathspecs', 'ls-files', '--stage', '-z', '--', name], capture=True),
                 'RELEASE_STAGED_DELETION_DRIFT: '+name)
        else:
            need(sha(c.run(['git', 'show', ':'+name], capture=True)) == entries[name], 'RELEASE_STAGED_BYTES: '+name)
    c.run(['git', 'commit', '-m', message])
    revision = c.git('rev-parse', 'HEAD')
    need(SHA.fullmatch(revision) and c.git('rev-parse', 'HEAD^') == base, 'RELEASE_COMMIT_PARENT')
    need(c.paths('diff', '--name-only', '--no-renames', '-z', base, revision, '--') == changed, 'RELEASE_COMMIT_SCOPE')
    for name in sorted(changed):
        if isinstance(entries[name], DeletedFile):
            need(not tree_entry(c, revision, name), 'RELEASE_COMMITTED_DELETION_DRIFT: '+name)
        else:
            need(sha(c.run(['git', 'show', revision+':'+name], capture=True)) == entries[name], 'RELEASE_COMMITTED_BYTES: '+name)
    verify_files(c.root, entries)
    need(not c.git('status', '--porcelain'), 'RELEASE_DIRTY_AFTER_COMMIT')
    print('RELEASE_SHA='+revision, flush=True)
    return revision


def check_origin(c):
    allowed = {'https://github.com/jhector1/zoeskoul.com', 'git@github.com:jhector1/zoeskoul.com',
               'ssh://git@github.com/jhector1/zoeskoul.com'}
    for mode in ([], ['--push']):
        urls = c.git('remote', 'get-url', *mode, '--all', 'origin').splitlines()
        need(len(urls) == 1 and urls[0].lower().removesuffix('.git') in allowed, 'RELEASE_ORIGIN_MISMATCH')


def remote_head(c, branch):
    ref = 'refs/heads/'+branch
    value = c.git('ls-remote', '--heads', 'origin', ref).splitlines()
    need(len(value) == 1, 'RELEASE_REMOTE_BRANCH_MISSING')
    parts = value[0].split('\t')
    need(len(parts) == 2 and SHA.fullmatch(parts[0]) and parts[1] == ref, 'RELEASE_REMOTE_BRANCH_IDENTITY')
    return parts[0]


def run_list(c, revision, branch, *, workflow=WORKFLOW):
    rows = json.loads(c.gh('run', 'list', '--workflow', workflow, '--commit', revision,
                          '--branch', branch, '--event', 'workflow_dispatch', '--limit', '100',
                          '--json', RUN_FIELDS, capture=True))
    need(isinstance(rows, list), 'RELEASE_RUN_LIST')
    for row in rows:
        validate_run(row, revision, branch)
    return rows


def validate_run(row, revision, branch):
    rid = str(row['databaseId'])
    need(RUN.fullmatch(rid) and row['headSha'] == revision and row['headBranch'] == branch
         and row['event'] == 'workflow_dispatch'
         and row['url'].lower() == f'https://github.com/{REPO.lower()}/actions/runs/{rid}', 'RELEASE_WORKFLOW_IDENTITY')
    return rid


def confirm_build(c, revision, branch, rid, with_signer=False, with_web=False, with_runner=False, with_hosted_runtime=False):
    rows = run_list(c, revision, branch)
    need(any(str(r['databaseId']) == rid for r in rows), 'RELEASE_RUN_NOT_IN_WORKFLOW')
    print('GITHUB_RUN_ID='+rid, flush=True)
    c.gh('run', 'watch', rid, '--exit-status')
    row = json.loads(c.gh('run', 'view', rid, '--json', RUN_FIELDS+',jobs', capture=True))
    need(validate_run(row, revision, branch) == rid and row['status'] == 'completed'
         and row['conclusion'] == 'success', 'RELEASE_WORKFLOW_NOT_SUCCESSFUL')
    jobs = {j['name']: j for j in row['jobs']}
    core = {'selection', 'images', 'runner'}
    extra = set(jobs) - core
    if with_hosted_runtime:
        hosted_ok = extra == {HOSTED_RUNTIME_JOB} and jobs[HOSTED_RUNTIME_JOB].get('conclusion') == 'success'
    else:
        # GitHub may report a skipped reusable workflow by its caller job
        # name or the expanded job name; old receipts may have no such job.
        hosted_ok = not extra or (extra in ({'hosted-runtime'},{HOSTED_RUNTIME_JOB}) and jobs[next(iter(extra))].get('conclusion') == 'skipped')
    current = core <= set(jobs) and hosted_ok and jobs['selection'].get('conclusion') == 'success'
    legacy = not with_hosted_runtime and set(jobs) == {'images', 'runner', 'hosted-runtime'} and jobs['hosted-runtime'].get('conclusion') == 'skipped'
    need(len(jobs) == len(row['jobs']) and (current or legacy) and
         jobs.get('images', {}).get('conclusion') == 'success' and
         jobs.get('runner', {}).get('conclusion') == ('success' if with_runner else 'skipped'), 'RELEASE_APPLICATION_ONLY_JOBS')
    if with_runner:
        runner_steps = {s['name']: s['conclusion'] for s in jobs['runner']['steps']}
        need(all(runner_steps.get(k) == 'success' for k in (RUNNER_DISK_STEP, RUNNER_PUBLISH_STEP)), 'RELEASE_RUNNER_ACCEPTANCE_STEPS')
    if with_hosted_runtime:
        steps = {s['name']: s['conclusion'] for s in jobs[HOSTED_RUNTIME_JOB]['steps']}
        need(all(steps.get(k)=='success' for k in (HOSTED_RUNTIME_BUILD_STEP,HOSTED_RUNTIME_TEST_STEP,HOSTED_RUNTIME_PUBLISH_STEP)), 'RELEASE_HOSTED_RUNTIME_ACCEPTANCE_STEPS')
        # Require the real custom-origin smoke result, not just a generic
        # successful container build. The reusable workflow owns the fixture.
        logs = c.gh('run','view',rid,'--log',capture=True).decode('utf-8',errors='replace')
        for marker in ('REAL_NODE_IMAGE_SMOKE=PASS','CUSTOM_DOMAIN_IMAGE_SMOKE=PASS'):
            need(re.search(r'(?:^|[ \t])'+re.escape(marker)+r'[ \t]*$',logs,re.M) is not None,'RELEASE_HOSTED_RUNTIME_SMOKE_MISSING:'+marker)
    steps = {s['name']: s['conclusion'] for s in jobs['images']['steps']}
    # A five-image candidate must never be adopted as an ordinary app release.
    need(steps.get(COORDINATED_CANDIDATE_STEP) in (None, 'skipped'), COORDINATED_CUTOVER_BLOCKER)
    need(steps.get(APP_STEP) == 'success' and steps.get(SIGNER_STEP) == ('success' if with_signer else 'skipped'), 'RELEASE_IMAGE_SELECTION_STEPS')
    need(steps.get(WEB_STEP) == 'success' if with_web else steps.get(WEB_STEP) in (None,'skipped'), 'RELEASE_SHARED_WEB_SELECTION_STEP')
    def image_digest(repository, tag):
        raw = c.run(['docker', 'buildx', 'imagetools', 'inspect', repository+':'+tag], capture=True).decode()
        matches = re.findall(r'^Digest:\s+(sha256:[0-9a-f]{64})\s*$', raw, re.M)
        need(len(matches) == 1, 'RELEASE_IMAGE_DIGEST_UNAVAILABLE')
        return repository+'@'+matches[0]
    images = {'app_image': image_digest(IMAGE, revision+'-native-hmr')}
    if with_signer: images['signer_image'] = image_digest(SIGNER_IMAGE, revision)
    if with_web: images['web_image'] = image_digest(WEB_IMAGE, revision+'-zoebuild')
    if with_runner: images['runner_image'] = image_digest(RUNNER_IMAGE, 'sha-'+revision)
    if with_hosted_runtime: images['hosted_runtime_image'] = image_digest(HOSTED_RUNTIME_IMAGE, revision)
    return images


def confirm_accounts_candidate(c, revision, rid):
    """Bind the existing platform CI job; no second build or promotion path."""
    need(SHA.fullmatch(revision) and RUN.fullmatch(rid), 'ACCOUNTS_BUILD_IDENTITY')
    gate=runpy.run_path(str(Path(__file__).resolve().parents[5]/'scripts/ci/verify-image-build-checks.py'))
    endpoint=f'repos/{REPO}/actions/runs/{rid}'
    def api(path,*flags):
        return json.loads(c.run(['gh','api','--hostname','github.com',path,*flags],capture=True))
    workflow=api(f'repos/{REPO}/actions/workflows/{gate["WORKFLOW"]}')
    run=api(endpoint)
    need(gate['candidate_run'](run,revision) and str(run['id'])==rid and
         type(workflow.get('id')) is int and workflow['id']>0 and run.get('workflow_id')==workflow['id'] and
         workflow.get('path')=='.github/workflows/'+gate['WORKFLOW'] and
         type(run.get('run_attempt')) is int and run['run_attempt']>0,'ACCOUNTS_BUILD_RUN_SCOPE')
    attempt=run['run_attempt']
    pages=api(endpoint+f'/attempts/{attempt}/jobs?per_page=100','--paginate','--slurp')
    need(isinstance(pages,list) and 0<len(pages)<=10 and all(isinstance(p,dict) and isinstance(p.get('jobs'),list) for p in pages),'ACCOUNTS_BUILD_JOB_PAGES')
    jobs=[j for page in pages for j in page['jobs'] if isinstance(j,dict) and j.get('name')==gate['JOB_NAMES']['accounts']]
    need(len(jobs)==1 and gate['successful_job'](jobs[0],gate['JOB_NAMES']['accounts']) and
         type(jobs[0].get('id')) is int and jobs[0]['id']>0 and
         jobs[0].get('run_id')==run['id'] and jobs[0].get('head_sha')==revision,'ACCOUNTS_BUILD_JOB_SCOPE')
    def registry_digest(ref):
        raw=c.run(['docker','buildx','imagetools','inspect',ref],capture=True).decode()
        matches=re.findall(r'^Digest:\s+(sha256:[0-9a-f]{64})\s*$',raw,re.M)
        need(len(matches)==1,'ACCOUNTS_BUILD_DIGEST')
        return matches[0]
    tag=ACCOUNTS_IMAGE+':'+revision
    digest=registry_digest(tag)
    logs=c.gh('run','view',rid,'--job',str(jobs[0]['id']),'--log',capture=True)
    need(gate['accounts_smoke_matches'](logs.decode('utf-8'),digest),'ACCOUNTS_BUILD_SMOKE_DIGEST')
    # Re-read the run and tag after evidence collection. The receipt carries
    # only immutable references, not a mutable candidate or prod tag.
    need(api(endpoint)==run,'ACCOUNTS_BUILD_RUN_DRIFT')
    image=ACCOUNTS_IMAGE+'@'+digest
    need(registry_digest(image)==digest and registry_digest(tag)==digest,'ACCOUNTS_BUILD_REGISTRY_PIN')
    pins={}
    for name in ACCOUNTS_SOURCE_PATHS:
        need(re.fullmatch(rb'100(?:644|755) blob [0-9a-f]{40}\t'+re.escape(name.encode())+rb'\x00',tree_entry(c,revision,name)),'ACCOUNTS_BUILD_SOURCE_SCOPE:'+name)
        pins[name]=sha(c.run(['git','show',revision+':'+name],capture=True))
    return {'revision':revision,'run_id':rid,'run_attempt':attempt,'job_id':jobs[0]['id'],
            'image':image,'run_log_sha256':sha(logs),'source_pins':pins,
            'oauth_authority':False,'activation_authorized':False}


def atomic_receipt(path, value):
    fd, temporary = tempfile.mkstemp(prefix='.release-', dir=path.parent)
    try:
        with os.fdopen(fd, 'w') as f:
            json.dump(value, f, sort_keys=True, indent=2)
            f.write('\n'); f.flush(); os.fsync(f.fileno())
        os.replace(temporary, path)
        fd = os.open(path.parent, os.O_RDONLY)
        try: os.fsync(fd)
        finally: os.close(fd)
    finally:
        if os.path.exists(temporary): os.unlink(temporary)


# Automatic mode is an explicit operator authorization to release the discovered
# ZoeBuild source. It never widens the original exact-manifest mode or calls a
# host activation endpoint. Unknown paths and non-linear histories require review.
AUTO_PREFIXES = ('apps/zoebuild/', 'apps/runner/', 'apps/web/', 'apps/admin/', 'packages/',
                 'zoe-infra/', 'docs/', '.github/workflows/')
AUTO_ROOT_FILES = {'package.json','pnpm-lock.yaml','pnpm-workspace.yaml',
                   'tsconfig.json','turbo.json','vitest.config.ts','README.md'}
# Exact additional source owners for the shared IDE and resource-policy release.
# Do not allow arbitrary scripts or unrelated Student source into automatic scope.
AUTO_REVIEWED_FILES = {
    'apps/student/src/components/learner-workspace/appAdapter.tsx',
    'apps/student/src/legacy-web/lib/ide/workspacePolicy.test.ts',
    'apps/student/src/legacy-web/lib/review/api/progress/schemas.ts',
    'scripts/check-zoebuild-hosting-policy.mjs',
    'scripts/check-zoebuild-hosting-policy.test.mjs',
    'scripts/isolated-billing-cluster.mjs',
    'scripts/isolated-billing-cluster.test.mjs',
    'scripts/run-isolated-billing-postgres.mjs',
}

def automatic_path(name):
    path=PurePosixPath(name)
    need(name and name==path.as_posix() and not path.is_absolute() and
         not any(part in ('.git','..') or part.lower().startswith('.env') for part in path.parts)
         and not any(ord(ch)<32 or ord(ch)==127 for ch in name) and '\\' not in name,
         'RELEASE_AUTO_UNSAFE_PATH')
    need(name in AUTO_ROOT_FILES or name in AUTO_REVIEWED_FILES or name.startswith(AUTO_PREFIXES),
         'RELEASE_AUTO_UNREVIEWED_PATH:'+name)
    need(not any(part.lower() in ('secrets','credentials','node_modules','.next','.cache') for part in path.parts)
         and not re.search(r'(?i)(?:^|[./_-])(?:credentials?|secret|private[-_]key)(?:[./_-]|$)',path.name)
         and path.suffix.lower() not in ('.pem','.key','.p12','.pfx','.jks','.sqlite','.db','.zip','.tar','.gz'),
         'RELEASE_AUTO_SENSITIVE_PATH:'+name)

def automatic_entries(c, base):
    paths=c.paths('diff','--name-only','--no-renames','-z',base,'--') | c.paths('ls-files','--others','--exclude-standard','-z')
    entries={}
    for name in sorted(paths):
        automatic_path(name)
        path=c.root/name
        need(path.resolve()==path and not path.is_symlink(),'RELEASE_AUTO_PATH_IDENTITY:'+name)
        if path.exists():
            need(path.is_file() and path.stat().st_size<=32*1024*1024,'RELEASE_AUTO_FILE_SCOPE:'+name)
            entries[name]=sha(path.read_bytes())
        else:
            entry=tree_entry(c,base,name)
            need(re.fullmatch(rb'100(?:644|755) blob [0-9a-f]{40}\t'+re.escape(name.encode())+rb'\x00',entry) is not None,
                 'RELEASE_AUTO_DELETION_SCOPE:'+name)
            entries[name]=DeletedFile(sha(c.run(['git','show',base+':'+name],capture=True)))
    return entries

def automatic_history(c, remote, local):
    need(c.git('merge-base',remote,local)==remote,'RELEASE_AUTO_DIVERGED_OR_BEHIND')
    commits=c.git('rev-list','--reverse','--parents',remote+'..'+local).splitlines()
    need(len(commits)<=64,'RELEASE_AUTO_HISTORY_LIMIT')
    parent=remote
    for line in commits:
        fields=line.split()
        need(len(fields)==2 and fields[1]==parent and SHA.fullmatch(fields[0]),'RELEASE_AUTO_NONLINEAR_HISTORY')
        revision=fields[0]
        for name in c.paths('diff','--name-only','--no-renames','-z',parent,revision,'--'):
            automatic_path(name)
            tree=tree_entry(c,revision,name)
            need(not tree or re.fullmatch(rb'100(?:644|755) blob [0-9a-f]{40}\t'+re.escape(name.encode())+rb'\x00',tree) is not None,
                 'RELEASE_AUTO_HISTORY_FILE_SCOPE:'+name)
        parent=revision
    need(parent==local,'RELEASE_AUTO_HISTORY_DRIFT')
    return [line.split()[0] for line in commits]

def automatic_regression(c):
    # The existing host-free gates are the authority. Never dispatch production
    # or provider writes merely to validate a candidate.
    for args in (
        ['node','--experimental-strip-types','scripts/check-zoebuild-hosting-policy.mjs','--check'],
        ['node','--experimental-strip-types','--test','scripts/check-zoebuild-hosting-policy.test.mjs'],
        ['node','--test','scripts/isolated-billing-cluster.test.mjs'],
        ['node','--experimental-strip-types','--test','apps/zoebuild/scripts/zoebuild-seo-image-autosave.test.mjs'],
        ['pnpm','--filter','@zoeskoul/build-contracts','test'],
        ['pnpm','--filter','@zoeskoul/build-executor-contracts','test'],
        ['pnpm','--filter','@zoeskoul/build-application','test'],
        ['pnpm','--filter','@zoeskoul/build-preparation','test'],
        ['pnpm','exec','vitest','run','packages/learner-workspace/src/lib/ide/ideProductConfig.test.ts'],
        ['pnpm','--dir','apps/student','typecheck'],
        ['pnpm','--dir','packages/platform-server','typecheck'],
        ['pnpm','--dir','apps/admin','exec','vitest','run','src'],
        ['pnpm','--dir','apps/admin','typecheck'],
        ['pnpm','--dir','apps/web','exec','vitest','run','builder-capabilities/route.test.ts'],
        ['pnpm','--dir','apps/web','typecheck'],
        ['pnpm','--dir','apps/zoebuild','exec','vitest','run','apps/zoebuild/src'],
        ['pnpm','--dir','apps/zoebuild','typecheck'],
        ['pnpm','--dir','apps/runner','exec','vitest','run','src'],
        ['pnpm','--dir','apps/runner','typecheck'],
        ['pnpm','--dir','packages/lesson-renderer','test'],
        ['pnpm','--dir','packages/lesson-renderer','typecheck'],
        ['node','--test','apps/zoebuild/scripts/zoebuild-worker-platform-identity.test.cjs',
         'apps/zoebuild/scripts/zoebuild-hosted-renewal-service.test.cjs'],
        ['bash','zoe-infra/hosts/zoebuild/deploy.sh','hosting-resource-self-test'],
        ['bash','zoe-infra/hosts/zoebuild/deploy.sh','hosted-renewal-self-test'],
        ['bash','zoe-infra/hosts/zoebuild/deploy.sh','cloudflare-edge-self-test'],
        ['bash','zoe-infra/hosts/zoebuild/deploy.sh','deployment-self-test'],
        ['bash','zoe-infra/hosts/zoebuild/deploy.sh','release-build-self-test'],
        ['bash','zoe-infra/hosts/zoebuild/deploy.sh','release-preflight-self-test'],
        ['bash','zoe-infra/hosts/zoebuild/deploy.sh','release-prepare-self-test'],
        ['bash','zoe-infra/hosts/zoebuild/deploy.sh','release-stage-hosted-self-test'],
        ['bash','zoe-infra/hosts/zoebuild/deploy.sh','release-automation-self-test'],
    ):c.run(args)
    print('AUTOMATIC_RELEASE_REGRESSION=PASS',flush=True)

# Reviewed for candidate construction only: changing artifact uniqueness is
# not an additive production migration and has no automatic activation plan.
from application_update import HOSTED_BUNDLE_IDENTITY_MIGRATION, HOSTED_BUNDLE_IDENTITY_MIGRATION_SHA


def automatic_review_migration(c,remote,changed):
    from application_update import (DOMAIN_REDIRECT_MIGRATION,DOMAIN_REDIRECT_MIGRATION_SHA,
                                    MANAGED_BINARY_SIZE_MIGRATION,MANAGED_BINARY_SIZE_MIGRATION_SHA)
    from application_update import ACCOUNT_STORAGE_MIGRATION,ACCOUNT_STORAGE_SHA
    prefix='packages/db/prisma/migrations/'
    known={prefix+name+'/migration.sql':(name,digest) for name,digest in (
        (ACCOUNT_STORAGE_MIGRATION,ACCOUNT_STORAGE_SHA),
        (DOMAIN_REDIRECT_MIGRATION,DOMAIN_REDIRECT_MIGRATION_SHA),
        (MANAGED_BINARY_SIZE_MIGRATION,MANAGED_BINARY_SIZE_MIGRATION_SHA),
        (HOSTED_BUNDLE_IDENTITY_MIGRATION,HOSTED_BUNDLE_IDENTITY_MIGRATION_SHA))}
    migrations={name for name in changed if name.startswith(prefix)}
    if not migrations:return []
    need(len(migrations)==1 and migrations<=known.keys(),'RELEASE_AUTO_REVIEW_UNREVIEWED_MIGRATION_SCOPE')
    relative=next(iter(migrations));name,digest=known[relative]
    path=c.root/relative
    need(not tree_entry(c,remote,relative) and path.resolve()==path and path.is_file() and
         not path.is_symlink() and sha(path.read_bytes())==digest,
         'RELEASE_AUTO_REVIEW_MIGRATION_PIN')
    return [{'name':name,'sha256':digest}]


def automatic_source(c,n,state_dir):
    branch=n.branch;review_only=getattr(n,'review_only',False);candidate_only=getattr(n,'candidate_only',False)
    need(c.git('branch','--show-current')==branch,'RELEASE_BRANCH_MISMATCH')
    need(not c.paths('diff','--cached','--name-only','-z','HEAD','--'),'RELEASE_AUTO_STAGED_CHANGES')
    local=c.git('rev-parse','HEAD');remote=remote_head(c,branch)
    c.run(['git','fetch','--no-tags','origin','refs/heads/'+branch])
    need(remote_head(c,branch)==remote,'RELEASE_AUTO_REMOTE_DRIFT')
    need(SHA.fullmatch(local) and SHA.fullmatch(remote),'RELEASE_AUTO_BASE_FORMAT')
    common=c.git('merge-base',local,remote)
    if common==local and local!=remote:
        # Only a clean, behind-only checkout can be advanced automatically.
        need(not review_only,'RELEASE_AUTO_REVIEW_BEHIND')
        need(not c.git('status','--porcelain'),'RELEASE_AUTO_BEHIND_DIRTY')
        c.run(['git','merge','--ff-only',remote])
        need(c.git('rev-parse','HEAD')==remote and not c.git('status','--porcelain'),'RELEASE_AUTO_FAST_FORWARD_DRIFT')
        local=remote
    commits=automatic_history(c,remote,local)
    entries=automatic_entries(c,local)
    redirect_migration='packages/db/prisma/migrations/20261220130000_zoebuild_domain_redirects/migration.sql'
    changed_since_remote=set(entries)|c.paths('diff','--name-only','--no-renames','-z',remote,local,'--')
    from application_update import MANAGED_BINARY_SIZE_MIGRATION,ACCOUNT_STORAGE_MIGRATION
    need(review_only or candidate_only or 'packages/db/prisma/migrations/'+ACCOUNT_STORAGE_MIGRATION+'/migration.sql' not in changed_since_remote,
         'RELEASE_AUTO_ACCOUNT_STORAGE_MIGRATION_ROLLOUT_REQUIRED')
    managed_binary_migration='packages/db/prisma/migrations/'+MANAGED_BINARY_SIZE_MIGRATION+'/migration.sql'
    # Candidate-only builds all five images; never implicitly authorize activation.
    need(review_only or candidate_only or managed_binary_migration not in changed_since_remote,
         'RELEASE_AUTO_MANAGED_BINARY_MIGRATION_ROLLOUT_REQUIRED')
    hosted_bundle_migration='packages/db/prisma/migrations/'+HOSTED_BUNDLE_IDENTITY_MIGRATION+'/migration.sql'
    need(review_only or candidate_only or hosted_bundle_migration not in changed_since_remote,
         'RELEASE_AUTO_HOSTED_BUNDLE_MIGRATION_ROLLOUT_REQUIRED')
    reviewed_migrations=automatic_review_migration(c,remote,changed_since_remote) if review_only or candidate_only else []
    if not (review_only or candidate_only):need(redirect_migration not in changed_since_remote,'RELEASE_AUTO_DOMAIN_REDIRECT_ROLLOUT_REQUIRED')
    # Snapshot both the already-committed history and the dirty-file bytes
    # before tests. Re-sample after tests; no generated or concurrent change
    # is silently included. A clean rerun can adopt the existing CI receipt.
    raw=''.join(('DELETE '+v.base_digest if isinstance(v,DeletedFile) else v)+'  '+k+'\n' for k,v in sorted(entries.items())).encode()
    scope={'schema':1,'branch':branch,'remote':remote,'local':local,'ahead':commits,
           'manifest':raw.decode(),'manifest_sha256':sha(raw)}
    source_id=sha(json.dumps(scope,sort_keys=True,separators=(',',':')).encode())
    source_receipt=state_dir/('source-'+source_id+'.json')
    print('AUTOMATIC_SOURCE_DISCOVERY='+json.dumps({'local':local,'remote':remote,'ahead':len(commits),'paths':sorted(entries),'sourceId':source_id},sort_keys=True),flush=True)
    automatic_regression(c)
    need(c.git('rev-parse','HEAD')==local and c.git('branch','--show-current')==branch and
         remote_head(c,branch)==remote and automatic_entries(c,local)==entries and
         not c.paths('diff','--cached','--name-only','-z','HEAD','--'),'RELEASE_AUTO_SOURCE_DRIFT')
    if review_only or candidate_only:
        need(automatic_review_migration(c,remote,changed_since_remote)==reviewed_migrations,
             'RELEASE_AUTO_REVIEW_MIGRATION_DRIFT')
    if review_only:
        review_receipt=state_dir/('review-'+source_id+'.json')
        atomic_receipt(review_receipt,{'schema':1,'phase':'local-regression-reviewed','source_id':source_id,
            'source':scope,'reviewed_migrations':reviewed_migrations,'commit_authorized':False,
            'activation_authorized':False})
        print('AUTOMATIC_RELEASE_SOURCE_REVIEW=PASS\nRELEASE_SOURCE_REVIEW_RECEIPT='+str(review_receipt)+
              '\nSOURCE_COMMITTED=NO\nSOURCE_PUSHED=NO\nCI_DISPATCHED=NO\nPRODUCTION_ACTIVATION_REQUESTED=NO',flush=True)
        return local,remote
    atomic_receipt(source_receipt, {**scope,'candidate_only':True,'reviewed_migrations':reviewed_migrations,'activation_authorized':False} if candidate_only else scope)
    revision=accepted_commit(c,local,branch,entries,n.message or 'chore(zoebuild): automated reviewed release') if entries else local
    # The exact approved history and at most one newly verified source commit
    # are the only allowed fast-forward push. Never force, rebase or reset.
    need(automatic_history(c,remote,revision)==commits+([revision] if entries else []),'RELEASE_AUTO_APPROVED_HISTORY_DRIFT')
    return revision,remote

def build(c, n, state_dir, *, sleep=time.sleep):
    with_signer = getattr(n, 'with_signer', False)
    with_web = getattr(n, 'with_web', False)
    with_runner = getattr(n, 'with_runner', False)
    with_hosted_runtime = getattr(n, 'with_hosted_runtime', False)
    accounts_run_id = getattr(n, 'accounts_run_id', None)
    commit_only = getattr(n, 'commit_only', False)
    auto = getattr(n, 'auto', False)
    review_only=getattr(n,'review_only',False)
    candidate_only=getattr(n,'candidate_only',False)
    need(type(candidate_only) is bool and (not candidate_only or
        (auto and not review_only and not any((commit_only,getattr(n,'stage_hosted',False),
            getattr(n,'bind_hosted',False),getattr(n,'activate',False),getattr(n,'accept_no_auto_rollback',False)))
         and (not any((with_signer,with_web,with_runner,with_hosted_runtime)) or
              all((with_signer,with_web,with_runner,with_hosted_runtime))))),'RELEASE_CANDIDATE_ONLY_SCOPE')
    if candidate_only:
        # One immutable revision, all five required images. Never narrow or
        # stage a partially built migration-bearing release.
        with_signer=with_web=with_runner=with_hosted_runtime=True
    need(type(review_only) is bool and (not review_only or
        (auto and not any((with_signer,with_web,with_runner,with_hosted_runtime,commit_only,
                          getattr(n,'preflight',False),getattr(n,'stage_hosted',False),
                          getattr(n,'bind_hosted',False),getattr(n,'activate',False),
                          getattr(n,'accept_no_auto_rollback',False))))),'RELEASE_REVIEW_ONLY_SCOPE')
    need(type(auto) is bool and (not auto or not n.manifest and not n.revision and not n.run_id and not commit_only),'RELEASE_AUTO_MODE')
    need(type(with_signer) is bool and type(with_web) is bool and type(with_runner) is bool and type(with_hosted_runtime) is bool and type(commit_only) is bool and
         (not commit_only or (n.manifest and not with_signer and not with_web and not with_runner and not with_hosted_runtime and not n.run_id)), 'RELEASE_BUILD_MODE')
    if accounts_run_id is not None:
        need(isinstance(accounts_run_id,str) and RUN.fullmatch(accounts_run_id) and n.branch=='main' and
             bool(n.revision) and not n.manifest and not auto and not commit_only and
             all((with_signer,with_web,with_runner,with_hosted_runtime)) and
             not any(getattr(n,k,False) for k in ('preflight','stage_hosted','bind_hosted','activate','accept_no_auto_rollback','review_only','candidate_only')),
             'ACCOUNTS_BUILD_ONLY_SCOPE')
        check_origin(c)
        need(c.git('branch','--show-current')=='main' and c.git('rev-parse','HEAD')==n.revision and
             not c.git('status','--porcelain') and remote_head(c,'main')==n.revision,'ACCOUNTS_BUILD_CLEAN_MAIN')
    need(c.git('check-ref-format', '--branch', n.branch) == n.branch, 'RELEASE_INVALID_BRANCH')
    check_origin(c)
    state_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
    need(not state_dir.is_symlink(), 'RELEASE_RECEIPT_DIRECTORY')
    with (state_dir/'lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        auto_remote=None
        if auto:
            revision,auto_remote=automatic_source(c,n,state_dir)
            if review_only:return revision
        elif n.manifest:
            need(remote_head(c, n.branch) == n.base, 'RELEASE_REMOTE_BASE_MISMATCH')
            entries = parse_manifest(Path(n.manifest).read_bytes(), n.manifest_sha)
            revision = accepted_commit(c, n.base, n.branch, entries, n.message)
        else:
            revision = n.revision
        need(SHA.fullmatch(revision), 'RELEASE_REVISION_FORMAT')
        receipt = state_dir/(revision+'.json')
        prior = json.loads(receipt.read_text()) if receipt.exists() else None
        if auto and not any((with_signer,with_web,with_runner,with_hosted_runtime)):
            # The Git baseline is not the deployed baseline. Until a verified
            # live component inventory is bound, conservatively build every
            # candidate rather than infer that an older production image is
            # current. Reuse the exact previously selected scope on resume.
            if prior:
                with_signer,with_web,with_runner,with_hosted_runtime=(
                    prior.get(key,False) for key in ('with_signer','with_web','with_runner','with_hosted_runtime'))
                need(all(type(x) is bool for x in (with_signer,with_web,with_runner,with_hosted_runtime)),'RELEASE_RECEIPT_BUILD_SCOPE')
            else:with_signer=with_web=with_runner=with_hosted_runtime=True
        if auto:
            print('AUTOMATIC_BUILD_SCOPE='+json.dumps({'app':True,'signer':with_signer,'web':with_web,'runner':with_runner,'hostedRuntime':with_hosted_runtime},sort_keys=True),flush=True)
        if prior:
            need(not n.run_id or not prior.get('run_id') or n.run_id == prior['run_id'], 'RELEASE_RECEIPT_RUN_MISMATCH')
            need(prior['revision'] == revision and prior['branch'] == n.branch, 'RELEASE_RECEIPT_IDENTITY')
            need(prior.get('accounts_run_id')==accounts_run_id and (accounts_run_id is not None or 'accounts_candidate' not in prior), 'ACCOUNTS_BUILD_RECEIPT_SCOPE')
            # Old application-only receipts predate this field. A previously
            # selected scope cannot be silently changed for an immutable tag.
            need(prior.get('with_signer', False) is with_signer and
                 (with_signer or 'signer_image' not in prior) and prior.get('with_web', False) is with_web and (with_web or 'web_image' not in prior) and
                 prior.get('with_runner', False) is with_runner and (with_runner or 'runner_image' not in prior) and
                 prior.get('with_hosted_runtime', False) is with_hosted_runtime and (with_hosted_runtime or 'hosted_runtime_image' not in prior), 'RELEASE_RECEIPT_BUILD_SCOPE')
        if accounts_run_id is not None:
            # Never supersede a legacy prepared or bound release with wider scope.
            need(all(p.name in (revision+'.json',revision+'.candidate-manifest.json')
                     for p in state_dir.glob(revision+'.*')), 'ACCOUNTS_BUILD_EXISTING_PREPARATION')
        accounts=confirm_accounts_candidate(c,revision,accounts_run_id) if accounts_run_id is not None else None
        if prior and 'accounts_candidate' in prior:
            need(prior['accounts_candidate']==accounts,'ACCOUNTS_BUILD_EVIDENCE_DRIFT')
        if not n.run_id:
            need(c.git('rev-parse', 'HEAD') == revision and c.git('branch', '--show-current') == n.branch
                 and not c.git('status', '--porcelain'), 'RELEASE_COMMITTED_SOURCE_REQUIRED')
            old = remote_head(c, n.branch)
            if old != revision:
                if auto:need(old==auto_remote,'RELEASE_AUTO_REMOTE_DRIFT')
                else:need(c.git('rev-parse', 'HEAD^') == old, 'RELEASE_PUSH_NOT_SINGLE_APPROVED_COMMIT')
                c.run(['git', 'push', 'origin', revision+':refs/heads/'+n.branch])
                need(remote_head(c, n.branch) == revision, 'RELEASE_PUSH_IDENTITY')
        if commit_only:
            print('RELEASE_SHA='+revision+'\nRELEASE_BRANCH='+n.branch+
                  '\nREVIEWED_SOURCE_COMMITTED_AND_PUSHED=PASS\nAPPLICATION_BUILD_REQUESTED=NO\nPRODUCTION_ACTIVATION_REQUESTED=NO', flush=True)
            return revision
        rows = run_list(c, revision, n.branch)
        rid = n.run_id or (prior or {}).get('run_id')
        if not rid and rows:
            need(len(rows) == 1, 'RELEASE_MULTIPLE_RUNS_USE_RUN_ID')
            rid = str(rows[0]['databaseId'])
        if not rid:
            need(not prior, 'RELEASE_DISPATCH_OUTCOME_UNKNOWN_USE_RUN_ID')
            need(remote_head(c, n.branch) == revision, 'RELEASE_BRANCH_CHANGED_BEFORE_DISPATCH')
            atomic_receipt(receipt, {'revision': revision, 'branch': n.branch, 'phase': 'dispatching', 'with_signer': with_signer, 'with_web': with_web, 'with_runner': with_runner, 'with_hosted_runtime':with_hosted_runtime,**({'accounts_run_id':accounts_run_id,'accounts_candidate':accounts} if accounts is not None else {})})
            # A lost response must not result in an automatic duplicate build.
            c.gh('workflow', 'run', WORKFLOW, '--ref', n.branch, '-f', 'native_hmr=true',
                 '-f', 'application_only=true', '-f', 'runner_only=false',
                 *(['-f', 'include_signer=true'] if with_signer else []),
                 *(['-f', 'include_web=true'] if with_web else []),
                 *(['-f', 'include_runner=true'] if with_runner else []),
                 *(['-f', 'include_hosted_runtime=true'] if with_hosted_runtime else []))
            for _ in range(30):
                rows = run_list(c, revision, n.branch)
                if rows: break
                sleep(2)
            need(len(rows) == 1, 'RELEASE_DISPATCH_UNCONFIRMED_USE_RUN_ID')
            rid = str(rows[0]['databaseId'])
        need(RUN.fullmatch(rid), 'RELEASE_RUN_ID_FORMAT')
        need(any(str(r['databaseId']) == rid for r in rows), 'RELEASE_RUN_NOT_IN_WORKFLOW')
        watching = {'revision': revision, 'branch': n.branch, 'phase': 'watching', 'run_id': rid, 'with_signer': with_signer, 'with_web': with_web, 'with_runner': with_runner, 'with_hosted_runtime':with_hosted_runtime,**({'accounts_run_id':accounts_run_id,'accounts_candidate':accounts} if accounts is not None else {})}
        for key in ('app_image', 'signer_image', 'web_image', 'runner_image','hosted_runtime_image'):
            if prior and key in prior: watching[key] = prior[key]
        # A previously dispatched run already has a durable intent. An
        # unrecorded, explicitly adopted run must first prove its requested
        # scope; a wrong-scope inspection must not poison its future receipt.
        if receipt.exists(): atomic_receipt(receipt, watching)
        images = confirm_build(c, revision, n.branch, rid, with_signer, with_web, with_runner, with_hosted_runtime)
        for key in ('app_image', 'signer_image', 'web_image', 'runner_image','hosted_runtime_image'):
            if prior and key in prior:
                need(images.get(key) == prior[key], 'RELEASE_IMAGE_DIGEST_DRIFT:'+key)
        if accounts is not None:
            need(confirm_accounts_candidate(c,revision,accounts_run_id)==accounts and remote_head(c,'main')==revision and
                 c.git('rev-parse','HEAD')==revision and c.git('branch','--show-current')=='main' and not c.git('status','--porcelain'),'ACCOUNTS_BUILD_EVIDENCE_DRIFT')
        atomic_receipt(receipt, {**watching, **images, 'phase': 'built'})
        candidate=state_dir/(revision+'.candidate-manifest.json')
        atomic_receipt(candidate,candidate_manifest(revision,n.branch,rid,images,sha(receipt.read_bytes()),accounts))
        print('RELEASE_CANDIDATE_MANIFEST='+str(candidate),flush=True)
        print('RELEASE_SHA='+revision+'\nRELEASE_BRANCH='+n.branch+'\nAPP_IMAGE='+images['app_image']+
              ('\nSIGNER_IMAGE='+images['signer_image']+'\nSIGNER_BUILD=PASS' if with_signer else '')+
              ('\nWEB_IMAGE='+images['web_image']+'\nSHARED_WEB_BUILD=PASS' if with_web else '')+
              ('\nRUNNER_IMAGE='+images['runner_image']+'\nRUNNER_BUILD=PASS' if with_runner else '')+
              ('\nHOSTED_RUNTIME_IMAGE='+images['hosted_runtime_image']+'\nCUSTOM_DOMAIN_IMAGE_SMOKE=PASS\nHOSTED_RUNTIME_BUILD=PASS' if with_hosted_runtime else '')+
              ('\nACCOUNTS_IMAGE='+accounts['image']+'\nACCOUNTS_BUILD=PASS\n'+ACCOUNTS_CUTOVER_BLOCKER+'=YES' if accounts is not None else '')+
              '\nAPPLICATION_BUILD=PASS\nRECEIPT='+str(receipt)+
              '\nDATABASE_MIGRATION_APPLIED=NO\nPRODUCTION_ACTIVATION_REQUESTED=NO', flush=True)
        return images['app_image']


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--branch', default='main')
    mode = p.add_mutually_exclusive_group(required=True)
    mode.add_argument('--manifest'); mode.add_argument('--revision')
    mode.add_argument('--auto', action='store_true', help='discover ZoeBuild source, run all local regression gates and build approved fast-forward release')
    p.add_argument('--review-only',action='store_true',help='discover and run local regression without commit, push, CI or activation')
    p.add_argument('--candidate-only',action='store_true',help='approve verified migration source and build all immutable images without staging or activation')
    p.add_argument('--manifest-sha'); p.add_argument('--base'); p.add_argument('--message'); p.add_argument('--run-id')
    p.add_argument('--with-signer', action='store_true', help='also build ingress signer')
    p.add_argument('--with-web', action='store_true', help='also build shared Web at the same revision')
    p.add_argument('--with-runner', action='store_true', help='also build and Linux-test Runner at the same revision')
    p.add_argument('--with-hosted-runtime', action='store_true', help='also build and smoke-test hosted runtime at the same reviewed revision')
    p.add_argument('--accounts-run-id', help='bind exact existing platform Accounts CI run to a build-only six-image candidate; no staging or activation')
    p.add_argument('--commit-only', action='store_true', help='commit and push reviewed manifest without dispatching CI')
    p.add_argument('--preflight', action='store_true', help='automatically observe live release preflight after a successful main build (no activation)')
    p.add_argument('--stage-hosted', action='store_true', help='continue through verified preparation and occupied static runtime staging; no activation')
    p.add_argument('--bind-hosted', action='store_true', help='continue through the combined hosted-runtime coordinator binding')
    p.add_argument('--activate', action='store_true', help='explicitly authorize the combined app + occupied static runtime maintenance')
    p.add_argument('--accept-no-auto-rollback', action='store_true')
    n = p.parse_args()
    need(n.activate==n.accept_no_auto_rollback and (not n.activate or n.bind_hosted),'RELEASE_ACTIVATION_EXPLICIT_SCOPE')
    if n.bind_hosted:need(n.stage_hosted,'RELEASE_BIND_REQUIRES_HOSTED_STAGE')
    if n.stage_hosted:
        need(not n.candidate_only,'RELEASE_CANDIDATE_ONLY_SCOPE')
        need(n.branch=='main' and not n.commit_only and not n.preflight and not any((n.with_signer,n.with_web,n.with_runner)),'RELEASE_HOSTED_STAGING_SCOPE')
        n.with_hosted_runtime=True
    need(not n.preflight or (n.branch == 'main' and not n.commit_only), 'RELEASE_PREFLIGHT_SCOPE')
    need((bool(n.manifest_sha) and bool(n.base) and bool(n.message) and not n.run_id) if n.manifest
         else (n.branch=='main' and not any((n.manifest_sha,n.base,n.run_id,n.commit_only))) if n.auto
         else not any((n.manifest_sha, n.base, n.message)), 'RELEASE_ARGUMENT_SCOPE')
    if n.revision: need(SHA.fullmatch(n.revision), 'RELEASE_REVISION_FORMAT')
    if n.base: need(SHA.fullmatch(n.base), 'RELEASE_BASE_FORMAT')
    if n.run_id: need(RUN.fullmatch(n.run_id), 'RELEASE_RUN_ID_FORMAT')
    root = Path(subprocess.check_output(['git', 'rev-parse', '--show-toplevel'], text=True).strip()).resolve()
    need(Path(__file__).resolve().parents[5] == root, 'RELEASE_WRONG_REPOSITORY')
    c = Commands(root)
    git_dir = Path(c.git('rev-parse', '--git-common-dir'))
    if not git_dir.is_absolute(): git_dir = root/git_dir
    build(c, n, git_dir.resolve()/'zoebuild-release-build')
    if n.stage_hosted:
        subprocess.run([sys.executable, '-B', str(Path(__file__).resolve().with_name('release_stage_hosted.py'))], cwd=root, check=True)
        if n.bind_hosted:
            subprocess.run([sys.executable,'-B',str(Path(__file__).resolve().with_name('release_bind_hosted.py')),*(['--activate','--accept-no-auto-rollback'] if n.activate else [])],cwd=root,check=True)
    elif n.preflight:
        subprocess.run([sys.executable, '-B', str(Path(__file__).resolve().with_name('release_preflight.py'))], cwd=root, check=True)


if __name__ == '__main__':
    os.umask(0o077)
    try: main()
    except (RuntimeError, OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError) as e:
        print('RELEASE_BUILD_BLOCKED='+ (str(e) if isinstance(e, RuntimeError) else type(e).__name__), file=sys.stderr)
        sys.exit(1)
