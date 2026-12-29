#!/usr/bin/env python3
"""Record the five-image CI candidate, never a live activation authorization."""
import json
import os
from pathlib import Path
import re
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'zoe-infra/hosts/zoebuild/production/deployment'))
import release_build as build

# Unique tags are intentional. Ordinary release_build and push-triggered CI
# must not resolve a subset of this coordinated candidate by their own tags.
COMPONENTS = {
    'app_image': (build.IMAGE, '-native-hmr-coordinated', 'APP_DIGEST'),
    'web_image': (build.WEB_IMAGE, '-zoebuild-coordinated', 'WEB_DIGEST'),
    'signer_image': (build.SIGNER_IMAGE, '-coordinated', 'SIGNER_DIGEST'),
    'accounts_image': (build.ACCOUNTS_IMAGE, '-coordinated', 'ACCOUNTS_DIGEST'),
    'payment_image': ('ghcr.io/jhector1/zoeskoul-payment', '-coordinated', 'PAYMENT_DIGEST'),
}


def registry_digest(ref):
    raw = subprocess.check_output(
        ['docker', 'buildx', 'imagetools', 'inspect', ref], text=True, timeout=60)
    matches = re.findall(r'^Digest:\s+(sha256:[a-f0-9]{64})\s*$', raw, re.M)
    build.need(len(matches) == 1, 'COORDINATED_REGISTRY_DIGEST')
    return matches[0]


def candidate(env, head, inspect=registry_digest):
    rev = env['GITHUB_SHA']
    run = env['GITHUB_RUN_ID']
    attempt = env['GITHUB_RUN_ATTEMPT']
    build.need(build.SHA.fullmatch(rev) and rev == head and
               env['GITHUB_REPOSITORY'].lower() == build.REPO.lower() and
               env['GITHUB_REF'] == 'refs/heads/main' and
               env['GITHUB_EVENT_NAME'] == 'workflow_dispatch' and
               build.RUN.fullmatch(run) and build.RUN.fullmatch(attempt),
               'COORDINATED_CI_IDENTITY')
    images, tags = {}, {}
    for key, (repo, suffix, variable) in COMPONENTS.items():
        digest = env[variable]
        build.need(re.fullmatch(r'sha256:[a-f0-9]{64}', digest),
                   'COORDINATED_IMAGE_DIGEST:' + key)
        tag, pin = repo + ':' + rev + suffix, repo + '@' + digest
        build.need(inspect(tag) == digest and inspect(pin) == digest,
                   'COORDINATED_REGISTRY_PIN:' + key)
        images[key], tags[key] = pin, tag
    # Bracket registry resolution to detect a concurrent tag replacement.
    for key, tag in tags.items():
        build.need(inspect(tag) == images[key].split('@')[1],
                   'COORDINATED_TAG_DRIFT:' + key)
    return {
        'schema': 1, 'kind': 'accounts-payment-production-build-candidate',
        'phase': 'built', 'revision': rev, 'branch': 'main',
        'workflow': build.WORKFLOW, 'run_id': run, 'run_attempt': int(attempt),
        'images': images, 'tags': tags,
        'payment_build_origins': {'website': 'https://zoeskoul.com',
                                  'builder': 'https://build.zoeskoul.com'},
        'activation_authorized': False,
        'activation_blockers': [build.COORDINATED_CUTOVER_BLOCKER],
    }


def main():
    head = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=ROOT, text=True).strip()
    result = candidate(os.environ, head)
    # This is only CI evidence. A live coordinator must independently verify
    # successful run/attempt, immutable digests and all production prerequisites.
    target = ROOT / 'coordinated-production-candidate.json'
    with target.open('x') as output:
        json.dump(result, output, indent=2, sort_keys=True)
        output.write('\n')
    with open(os.environ['GITHUB_STEP_SUMMARY'], 'a') as summary:
        summary.write('\n## Coordinated production candidate (build only)\n')
        for key, image in result['images'].items():
            summary.write(f'- {key}: `{image}`\n')
        summary.write('\nActivation **not authorized**.\n')
    print('COORDINATED_PRODUCTION_CANDIDATE=BUILT_ONLY')
    print(build.COORDINATED_CUTOVER_BLOCKER + '=YES')


if __name__ == '__main__':
    main()
