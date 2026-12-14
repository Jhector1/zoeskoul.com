#!/usr/bin/env python3
"""Shared, non-mutating Docker image retention planning for ZoeInfra.

Only a future accepted activation journal may supply current/rollback pins for
an executable cleanup. This module intentionally issues no Docker removal calls.
"""
import json
import os
import pwd
import re
import socket
import subprocess
import sys

POLICY = {'activeVersions': 1, 'rollbackVersions': 1,
          'maximumSteadyStateVersions': 2, 'pruneAfterSuccessfulDeployment': True,
          'protectAllContainerReferences': True, 'forceRemove': False,
          'pruneVolumes': False}
ID = re.compile(r'sha256:[0-9a-f]{64}')
REPO = re.compile(r'[a-z0-9.-]+(?:[:][0-9]+)?(?:/[a-z0-9._-]+)+')
D = ['/usr/bin/docker', '--host', 'unix:///var/run/docker.sock']


def require(ok, code):
    if not ok:
        raise RuntimeError(code)


def repo_of(ref):
    if '@' in ref:
        return ref.split('@', 1)[0]
    return ref.rsplit(':', 1)[0] if ':' in ref.rsplit('/', 1)[-1] else ref


def plan(repo, images, container_ids, current, rollback, protected=(), *, accepted=False):
    """Pure planner. Current/rollback/protected are *local image IDs*, not tags.

    All container references (running AND stopped) and externally supplied
    retained-release or in-flight pins must be included by the caller. No
    guessing from image age or tag names. Unknown or cross-repo aliases are
    not removal candidates. Multiple current IDs are allowed only pre-cutover.
    """
    require(bool(REPO.fullmatch(repo)), 'RETENTION_REPOSITORY_INVALID')
    inventory = {}
    for row in images:
        image_id = row['Id']
        require(bool(ID.fullmatch(image_id)) and image_id not in inventory, 'RETENTION_IMAGE_INVENTORY_INVALID')
        inventory[image_id] = row
    current, rollback, protected, container_ids = map(set, (current, rollback, protected, container_ids))
    required = current | rollback | protected | container_ids
    require(all(ID.fullmatch(i) for i in required) and required <= set(inventory), 'RETENTION_REFERENCED_IMAGE_MISSING')
    family = {}
    for i, row in inventory.items():
        refs = sorted(set((row.get('RepoTags') or []) + (row.get('RepoDigests') or [])))
        refs = [r for r in refs if r not in ('<none>:<none>', '<none>@<none>')]
        repos = {repo_of(r) for r in refs}
        if repo in repos:
            family[i] = repos
    require((current | rollback) <= set(family), 'RETENTION_PIN_OUTSIDE_FAMILY')
    if accepted:
        require(len(current) == 1 and len(rollback) == 1, 'RETENTION_ACCEPTED_PAIR_REQUIRED')
    rows = []
    for i, repos in sorted(family.items()):
        reasons = []
        if i in current: reasons.append('active')
        if i in rollback: reasons.append('rollback')
        if i in protected: reasons.append('retained-or-in-flight')
        if i in container_ids: reasons.append('container-reference')
        if repos != {repo}: reasons.append('shared-repository-alias')
        if not accepted: reasons.append('activation-not-accepted')
        rows.append({'image_id': i, 'action': 'keep' if reasons else 'eligible-after-revalidation', 'reasons': reasons})
    return {'repository': repo, 'policy': POLICY, 'accepted_activation': accepted,
            'local_family_versions': len(rows), 'images': rows,
            'eligible_count': sum(r['action'] == 'eligible-after-revalidation' for r in rows),
            'deletion_performed': False}


def output(args):
    return subprocess.check_output(args, text=True, stderr=subprocess.DEVNULL).strip()


def inventory(docker):
    ids = sorted(set(output(docker + ['image', 'ls', '-aq', '--no-trunc']).splitlines()))
    images = []
    for offset in range(0, len(ids), 100):
        images.extend(json.loads(output(docker + ['image', 'inspect'] + ids[offset:offset+100])))
    containers = output(docker + ['ps', '-aq', '--no-trunc']).splitlines()
    refs = set()
    for offset in range(0, len(containers), 100):
        rows = json.loads(output(docker + ['container', 'inspect'] + containers[offset:offset+100]))
        refs.update(row['Image'] for row in rows)
    return images, refs


def resolve(images, ref):
    # Match only the immutable registry digest, never a mutable tag.
    matches = [r['Id'] for r in images if ref in (r.get('RepoDigests') or [])]
    require(len(matches) == 1, 'RETENTION_IMMUTABLE_IMAGE_NOT_LOCAL')
    return matches[0]


def preview(role, manifest):
    require(os.geteuid() == 0 and socket.gethostname() == manifest['HOSTS'][role][1], 'RETENTION_HOST_IDENTITY')
    if role == 'web':
        groups = [(D, 'app', ['zoebuild-web-zoebuild-1', 'zoebuild-web-zoebuild-generation-worker-1', 'zoebuild-web-zoebuild-private-authority-1']),
                  (D, 'signer', ['zoebuild-web-zoebuild-ingress-signer-1'])]
    else:
        require(role == 'infra', 'RETENTION_HOST_ROLE')
        p = pwd.getpwnam('zoebuild-publish'); uid = manifest['HOSTING_UID']
        require(p.pw_uid == uid, 'RETENTION_ROOTLESS_UID')
        rd = ['/usr/sbin/runuser', '-u', p.pw_name, '--', 'env', '-u', 'DOCKER_HOST', '-u', 'DOCKER_CONTEXT',
              f'XDG_RUNTIME_DIR=/run/user/{uid}', '/usr/bin/docker', '--host', f'unix:///run/user/{uid}/docker.sock']
        require(any(x.split(',')[0] == 'name=rootless' for x in json.loads(output(rd + ['info', '--format', '{{json .SecurityOptions}}']))), 'RETENTION_ROOTLESS_ENGINE')
        groups = [(D, 'runner', ['zoebuild-runner-runner-1']), (rd, 'runtime', [])]
    for docker, key, names in groups:
        images, refs = inventory(docker)
        ref = manifest['IMAGES'][key]
        candidate = resolve(images, ref)
        active = set()
        for name in names:
            row = json.loads(output(docker + ['container', 'inspect', name]))[0]
            require(row['State']['Running'], 'RETENTION_SERVICE_NOT_RUNNING')
            active.add(row['Image'])
        if key == 'runtime':
            with open('/etc/zoebuild-hosting/runtime.json') as f:
                policy = json.load(f)
            active.add(resolve(images, policy['image']))
        result = plan(repo_of(ref), images, refs, active, (), (candidate,), accepted=False)
        print(json.dumps({'component': key, **result}, sort_keys=True), flush=True)
    print('IMAGE_RETENTION_PREVIEW=PASS NO_IMAGE_REMOVAL=YES', flush=True)


def selftest():
    repo = 'ghcr.io/example/service'
    ids = ['sha256:' + format(n, '064x') for n in range(1, 8)]
    rows = [{'Id': i, 'RepoTags': [repo+':v'+str(n)], 'RepoDigests': []} for n, i in enumerate(ids)]
    rows[4]['RepoTags'].append('ghcr.io/example/other:v1')
    rows[5]['RepoTags'] = ['ghcr.io/example/service-other:v1']
    rows[6]['RepoTags'] = ['<none>:<none>']
    r = plan(repo, rows, [ids[2]], [ids[0]], [ids[1]], (), accepted=True)
    require(r['eligible_count'] == 1 and [x['image_id'] for x in r['images'] if x['action'] != 'keep'] == [ids[3]], 'RETENTION_TEST_ELIGIBLE')
    r = plan(repo, rows, [ids[2]], [ids[0]], [ids[1]], [ids[3]], accepted=True)
    require(r['eligible_count'] == 0, 'RETENTION_TEST_PENDING')
    r = plan(repo, rows, [], [ids[0],ids[1]], [], [ids[2]], accepted=False)
    require(r['eligible_count'] == 0, 'RETENTION_TEST_PRE_ACCEPTANCE')
    for args in [([ids[0]], [], []), ([ids[0]], [ids[5]], []), ([ids[0]], [ids[1]], ['sha256:'+'f'*64])]:
        try: plan(repo, rows, [], *args, accepted=True)
        except RuntimeError: pass
        else: raise RuntimeError('RETENTION_TEST_EXPECTED_REJECTION')
    print('IMAGE_RETENTION_SELF_TEST=PASS (6 cases; no Docker access)', flush=True)


if __name__ == '__main__':
    if sys.argv[1:] == ['--self-test']:
        selftest()
    else:
        preview(sys.argv[1], json.loads(sys.argv[2]))
