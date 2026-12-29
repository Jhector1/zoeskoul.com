#!/usr/bin/env python3
"""Adopt split-run immutable ZoeBuild candidate evidence, not activation authority.

Intentionally writes a separate receipt. Legacy single-run activation paths must
not mistake a reviewed candidate for a prepared or authorized release.
"""
import argparse
from datetime import datetime, timedelta
import fcntl
import json
import os
from pathlib import Path
import re
import runpy
import stat
import subprocess
import sys

import release_build as build
import release_preflight as preflight

HERE = Path(__file__).resolve().parent
CONTROLLER = 'zoe-infra/hosts/zoebuild/production/CONTROLLER.sha256'
RENDERER_WORKFLOW = 'zoebuild-thumbnail-renderer.yml'
RENDERER_IMAGE = 'ghcr.io/jhector1/zoeskoul-zoebuild-thumbnail-renderer'
RENDERER_PUBLISH = 'Publish unique candidate tag and verify registry digest'
IMAGE_RECORD = 'Verify and record image digests'
# Reuse the existing repository identities and acceptance-step names.
COMPONENTS = {
    'app_image': (build.IMAGE, build.WORKFLOW, 'images', (build.APP_STEP, IMAGE_RECORD)),
    'signer_image': (build.SIGNER_IMAGE, build.WORKFLOW, 'images', (build.SIGNER_STEP, IMAGE_RECORD)),
    'runner_image': (build.RUNNER_IMAGE, build.WORKFLOW, 'runner', (build.RUNNER_DISK_STEP, build.RUNNER_PUBLISH_STEP)),
    'renderer_image': (RENDERER_IMAGE, RENDERER_WORKFLOW, 'candidate', (
        'Build isolated renderer candidate locally on CI', 'Verify image contract and record exact dependencies', RENDERER_PUBLISH)),
    'hosted_runtime_image': (build.HOSTED_RUNTIME_IMAGE, build.WORKFLOW, build.HOSTED_RUNTIME_JOB,
        (build.HOSTED_RUNTIME_BUILD_STEP, build.HOSTED_RUNTIME_TEST_STEP, build.HOSTED_RUNTIME_PUBLISH_STEP)),
}
need = build.need


def descriptor(value):
    need(isinstance(value, dict) and set(value) == {'schema', 'revision', 'components'} and
         value['schema'] == 1 and isinstance(value['revision'], str) and build.SHA.fullmatch(value['revision']),
         'MULTI_RUN_DESCRIPTOR')
    rows = value['components']
    need(isinstance(rows, dict) and set(rows) == set(COMPONENTS), 'MULTI_RUN_COMPONENT_SCOPE')
    for key, row in rows.items():
        need(isinstance(row, dict) and set(row) == {'image', 'run_id'} and
             preflight.image_pin(row['image'], COMPONENTS[key][0]) and
             isinstance(row['run_id'], str) and build.RUN.fullmatch(row['run_id']), 'MULTI_RUN_COMPONENT_PIN:'+key)
    need(rows['app_image']['run_id'] == rows['signer_image']['run_id'] == rows['runner_image']['run_id'],
         'MULTI_RUN_PLATFORM_GROUP')
    need(len({row['run_id'] for row in rows.values()}) == 3, 'MULTI_RUN_RUN_SCOPE')
    return value


def workflow_evidence(c, revision, workflow, rid):
    rows = build.run_list(c, revision, 'main', workflow=workflow)
    need(any(str(r['databaseId']) == rid for r in rows), 'MULTI_RUN_WRONG_WORKFLOW:'+rid)
    row = json.loads(c.gh('run', 'view', rid, '--json', build.RUN_FIELDS+',jobs', capture=True))
    need(build.validate_run(row, revision, 'main') == rid and row['status'] == 'completed' and
         row['conclusion'] == 'success', 'MULTI_RUN_NOT_SUCCESSFUL:'+rid)
    jobs = {j['name']: j for j in row['jobs']}
    need(len(jobs) == len(row['jobs']), 'MULTI_RUN_DUPLICATE_JOB')
    need(all(step.get('name') != build.COORDINATED_CANDIDATE_STEP or
             step.get('conclusion') == 'skipped'
             for step in jobs.get('images', {}).get('steps', [])),
         build.COORDINATED_CUTOVER_BLOCKER)
    raw = c.gh('run', 'view', rid, '--log', capture=True)
    return jobs, raw


def step_messages(raw, job, step):
    # gh --log: job<TAB>step<TAB>UTC timestamp message. Do not accept digest
    # mentions in unrelated jobs, setup scripts, or build-base image logs.
    messages = []
    for line in raw.decode('utf-8', errors='strict').splitlines():
        fields = line.split('\t', 2)
        if len(fields) == 3 and fields[:2] == [job, step]:
            match = re.fullmatch(r'\d{4}-\d\d-\d\dT\S+Z (.*)', fields[2])
            if match:
                messages.append(match.group(1).strip())
    return messages



def hosted_records(raw, job, steps, revision):
    """Recover exact hosted records when gh cannot attribute reusable steps.

    Successful step metadata is still mandatory. For UNKNOWN STEP, use the
    matching step's UTC execution window, allowing only its final second of
    timestamp rounding. Never accept a record assigned to another named step.
    """
    publish = re.compile(re.escape(revision)+r': digest: (sha256:[0-9a-f]{64}) size: [1-9][0-9]*')
    markers = {'REAL_NODE_IMAGE_SMOKE=PASS', 'CUSTOM_DOMAIN_IMAGE_SMOKE=PASS'}
    meta = {s['name']: s for s in steps}
    records = {build.HOSTED_RUNTIME_PUBLISH_STEP: [], build.HOSTED_RUNTIME_TEST_STEP: []}
    fallback = False

    def utc(value):
        need(isinstance(value, str) and value.endswith('Z'), 'MULTI_RUN_HOSTED_LOG_TIME')
        return datetime.fromisoformat(value.replace('Z', '+00:00'))

    for line in raw.decode('utf-8', errors='strict').splitlines():
        fields = line.split('\t', 2)
        if len(fields) != 3 or fields[0] != job:
            continue
        match = re.fullmatch(r'(\d{4}-\d\d-\d\dT\S+Z) (.*)', fields[2])
        if not match:
            continue
        stamp, msg = match.groups()
        msg = msg.strip()
        target = (build.HOSTED_RUNTIME_PUBLISH_STEP if publish.fullmatch(msg) else
                  build.HOSTED_RUNTIME_TEST_STEP if msg in markers else None)
        if target is None or fields[1] not in (target, 'UNKNOWN STEP'):
            continue
        when = utc(stamp)
        if fields[1] == 'UNKNOWN STEP':
            fallback = True
            start = utc(meta[target].get('startedAt'))
            end = utc(meta[target].get('completedAt'))
            need(start <= end and start <= when < end+timedelta(seconds=1),
                 'MULTI_RUN_HOSTED_LOG_WINDOW:'+target)
        records[target].append((when, msg))
    pushes = records[build.HOSTED_RUNTIME_PUBLISH_STEP]
    smokes = records[build.HOSTED_RUNTIME_TEST_STEP]
    if fallback and pushes and smokes:
        need(max(t for t, _ in smokes) < min(t for t, _ in pushes),
             'MULTI_RUN_HOSTED_LOG_ORDER')
    return ({publish.fullmatch(m).group(1) for _, m in pushes}, {m for _, m in smokes})

def verify_component(key, row, revision, jobs, raw):
    _, _, job, required = COMPONENTS[key]
    need(job in jobs and jobs[job]['conclusion'] == 'success', 'MULTI_RUN_JOB:'+key)
    steps = {s['name']: s['conclusion'] for s in jobs[job]['steps']}
    need(len(steps) == len(jobs[job]['steps']) and all(steps.get(s) == 'success' for s in required),
         'MULTI_RUN_ACCEPTANCE:'+key)
    digest = row['image'].split('@')[1]
    messages = step_messages(raw, job, required[-1])
    if key in ('app_image', 'signer_image'):
        label = 'APP_DIGEST' if key == 'app_image' else 'SIGNER_DIGEST'
        pins = {m.split(': ', 1)[1] for m in messages if re.fullmatch(label+r': sha256:[0-9a-f]{64}', m)}
        need(pins == {digest}, 'MULTI_RUN_PUBLISHED_DIGEST:'+key)
        need(steps.get(build.WEB_STEP) in (None, 'skipped'), 'MULTI_RUN_SHARED_WEB_SCOPE')
    elif key in ('runner_image', 'renderer_image'):
        tag = 'sha-'+revision
        tag_pattern = re.escape(tag) if key == 'runner_image' else re.escape(tag+'-run-'+row['run_id']+'-')+r'[1-9][0-9]*'
        pins = {m.group(1) for s in messages if (m := re.fullmatch(tag_pattern+r': digest: (sha256:[0-9a-f]{64}) size: [0-9]+', s))}
        need(pins == {digest}, 'MULTI_RUN_PUBLISHED_DIGEST:'+key)
    else:
        # Reusable workflow logs may lack CLI step attribution. Preserve exact
        # job, successful step metadata, timestamp windows and record syntax.
        pins, smoke = hosted_records(raw, job, jobs[job]['steps'], revision)
        need(pins == {digest}, 'MULTI_RUN_PUBLISHED_DIGEST:'+key)
        for marker in ('REAL_NODE_IMAGE_SMOKE=PASS', 'CUSTOM_DOMAIN_IMAGE_SMOKE=PASS'):
            need(marker in smoke, 'MULTI_RUN_HOSTED_SMOKE:'+marker)
    return {'run_id': row['run_id'], 'image': row['image'], 'job': job, 'acceptance_steps': list(required),
            'workflow': COMPONENTS[key][1], 'run_log_sha256': build.sha(raw)}


def verify_registry(c, image):
    raw = c.run(['docker', 'buildx', 'imagetools', 'inspect', image], capture=True).decode()
    need(re.findall(r'^Digest:\s+(sha256:[0-9a-f]{64})\s*$', raw, re.M) == [image.split('@')[1]],
         'MULTI_RUN_REGISTRY_DIGEST')


def controller_evidence(c, changed):
    # Exact manifest evidence only. Transition eligibility is checked separately.
    import activation
    package = runpy.run_path(str((c.root / CONTROLLER).with_name('package-hosting.py')))
    files = package['contents']()
    pins = {n: build.sha(raw) for n, raw in files.items() if n.startswith('controller/')}
    need(pins in (activation.V154_CONTROLLER_PINS,activation.OCCUPIED_NEXT,activation.ARTIFACT_HOTFIX_NEXT,activation.BRANDING_PRESENTATION_NEXT,activation.PLATFORM_REDIRECT_NEXT,activation.MULTI_DOMAIN_NEXT), 'MULTI_RUN_CONTROLLER_NOT_REVIEWED')
    return {'manifest_sha256': build.sha(files['CONTROLLER.sha256']),
            'bundle_sha256': build.sha(package['archive'](files)), 'pins': pins}


def source_evidence(c, revision, *, controller=controller_evidence):
    build.check_origin(c)
    head = c.git('rev-parse', 'HEAD')
    need(build.SHA.fullmatch(head) and c.git('branch', '--show-current') == 'main' and
         build.remote_head(c, 'main') == head and not c.git('status', '--porcelain'), 'MULTI_RUN_CLEAN_MAIN_REQUIRED')
    c.run(['git', 'merge-base', '--is-ancestor', revision, head])
    changed = c.paths('diff', '--name-only', '--no-renames', '-z', revision, head, '--')
    need(all(p == CONTROLLER or (preflight.deployment_tooling_path(p) and '/recovery-evidence/' not in p) for p in changed),
         'MULTI_RUN_POST_BUILD_SOURCE_DRIFT')
    for path in changed:
        # Reject symlinks and deletion; no hidden controller input changes.
        entry = build.tree_entry(c, head, path)
        need(re.fullmatch(rb'100(?:644|755) blob [0-9a-f]{40}\t'+re.escape(path.encode())+rb'\x00', entry),
             'MULTI_RUN_POST_BUILD_FILE_SCOPE:'+path)
    return {'tooling_revision': head, 'changed_paths': sorted(changed), 'controller': controller(c, changed)}


def review(c, value, *, source=source_evidence):
    value = descriptor(value)
    revision = value['revision']
    start = source(c, revision)
    evidence = {}
    runs = {}
    for key, row in value['components'].items():
        workflow = COMPONENTS[key][1]
        identity = (workflow, row['run_id'])
        if identity not in runs:
            runs[identity] = workflow_evidence(c, revision, *identity)
        evidence[key] = verify_component(key, row, revision, *runs[identity])
        verify_registry(c, row['image'])
    need(source(c, revision) == start, 'MULTI_RUN_SOURCE_DRIFT')
    return {'schema': 1, 'phase': 'multi-run-candidate-reviewed', 'build_revision': revision,
            **start, 'components': evidence, 'retain_shared_web': True,
            'activation_authorized': False, 'production_preflight_completed': False}


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--descriptor', type=Path, required=True)
    args = p.parse_args()
    c = build.Commands(HERE.parents[4])
    need(Path(c.git('rev-parse', '--show-toplevel')).resolve() == c.root, 'MULTI_RUN_REPOSITORY')
    raw = args.descriptor.read_bytes()
    need(len(raw) <= 65536, 'MULTI_RUN_DESCRIPTOR_SIZE')
    value = descriptor(json.loads(raw))
    state = (c.root / c.git('rev-parse', '--git-common-dir')).resolve() / 'zoebuild-release-build'
    state.mkdir(mode=0o700, exist_ok=True)
    s = state.lstat()
    need(stat.S_ISDIR(s.st_mode) and s.st_uid == os.getuid() and not s.st_mode & 0o077, 'MULTI_RUN_STATE_DIRECTORY')
    lock = os.open(state/'.multi-run-review.lock', os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    with os.fdopen(lock, 'rb+') as handle:
        s = os.fstat(handle.fileno())
        need(stat.S_ISREG(s.st_mode) and s.st_uid == os.getuid() and not s.st_mode & 0o077, 'MULTI_RUN_LOCK')
        fcntl.flock(handle, fcntl.LOCK_EX)
        result = review(c, value)
        result['descriptor_sha256'] = build.sha(raw)
        path = state/(value['revision']+'.'+result['tooling_revision']+'.multi-run-candidate.json')
        if os.path.lexists(path):
            need(json.loads(preflight.private_read(path)) == result, 'MULTI_RUN_EXISTING_RECEIPT_DRIFT')
        else:
            build.atomic_receipt(path, result)
    print('MULTI_RUN_CANDIDATE=PASS\nMULTI_RUN_RECEIPT='+str(path)+
          '\nBUILD_DISPATCHED=NO\nPRODUCTION_MUTATED=NO\nACTIVATION_AUTHORIZED=NO')


if __name__ == '__main__':
    os.umask(0o077)
    try:
        main()
    except (RuntimeError, OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError) as exc:
        print('MULTI_RUN_CANDIDATE_BLOCKED='+str(exc), file=sys.stderr)
        sys.exit(1)
