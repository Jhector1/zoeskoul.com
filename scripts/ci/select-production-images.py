#!/usr/bin/env python3
"""Conservative dependency-aware selection for build-images.yml, never promotion."""
import argparse
import json
import os
import subprocess
import sys

IMAGES = {
    'zoehosting': ('zoeskoul-zoehosting', 'apps/zoehosting/Dockerfile'),
    'zoestorage': ('zoeskoul-zoestorage', 'apps/zoestorage/Dockerfile'),
    'web': ('zoeskoul-web', 'apps/web/Dockerfile'),
    'accounts': ('zoeskoul-accounts', 'apps/accounts/Dockerfile'),
    'runner': ('zoeskoul-runner', 'apps/runner/Dockerfile'),
    'runtime': ('zoeskoul-runtime', 'apps/runner/runtime/Dockerfile'),
}
APP_IMAGES = {'zoehosting', 'zoestorage', 'web', 'accounts', 'runner'}
RUNTIME_INPUTS = {
    'apps/runner/runtime/Dockerfile', 'apps/runner/runtime/react-vite-v1/package.json',
    'apps/runner/runtime/react-vite-v1/pnpm-lock.yaml', 'apps/runner/pty-runner.py',
    'apps/runner/runtime/workspace-entrypoint.sh', 'apps/runner/runtime/workspace-file-worker.py',
}

def git(*args):
    return subprocess.check_output(['git', *args], stderr=subprocess.DEVNULL)

def graph(rev):
    packages = {}
    for path in git('ls-tree', '-r', '--name-only', rev).decode().splitlines():
        parts = path.split('/')
        if len(parts) != 3 or parts[0] not in ('apps', 'packages') or parts[2] != 'package.json':
            continue
        pkg = json.loads(git('show', f'{rev}:{path}'))
        if 'name' not in pkg:
            continue
        deps = set()
        for field in ('dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'):
            deps.update(pkg.get(field, {}))
        packages['/'.join(parts[:2])] = (pkg['name'], deps)
    return packages

def closure(packages, image):
    by_name = {name: root for root, (name, _) in packages.items()}
    todo = [f'apps/{image}']
    roots = set()
    # Web directly imports extracted canonical Payment operations outside its
    # declared package dependencies. Include their declared dependencies too.
    # During cutover the embedded adapter and the private service share
    # source preparation and the same command implementation.
    if image in ('zoebuild','zoehosting') and 'apps/zoehosting' in packages:
        todo.extend(['apps/zoehosting','apps/zoebuild','apps/payment'])
    if image == 'web':
        todo.append('apps/payment')
    while todo:
        root = todo.pop()
        if root in roots:
            continue
        roots.add(root)
        if root in packages:
            todo.extend(by_name[d] for d in packages[root][1] if d in by_name)
    return roots

def manual_candidates(paths, old, new):
    # Dedicated manual workflows stay out of the automatic push matrix.
    # One Mail image supplies both web and worker.
    changed = {'/'.join(p.split('/')[:2]) for p in paths}
    global_change = bool(set(paths) & {'package.json','pnpm-workspace.yaml','pnpm-lock.yaml','.dockerignore','tsconfig.base.json'})
    return {app for app in ('zoemail','zoebuild')
            if global_change or changed & (closure(old, app) | closure(new, app) | {'packages/ui-styles'})}

def select(paths, old, new):
    result = set()
    closures = {i: closure(old, i) | closure(new, i) for i in APP_IMAGES}
    for p in paths:
        if p in RUNTIME_INPUTS or p == '.dockerignore':
            result.add('runtime')
        if p.startswith('apps/runner/runtime/'):
            continue
        if p.startswith(('.github/workflows/', 'scripts/ci/', 'docs/')) or p in ('README.md', 'LICENSE'):
            continue
        if p in ('package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', '.npmrc', '.dockerignore'):
            result.update(APP_IMAGES)
            continue
        parts = p.split('/')
        if len(parts) >= 3 and parts[0] in ('apps', 'packages'):
            root = '/'.join(parts[:2])
            for image in APP_IMAGES:
                if root in closures[image]:
                    # Merchant-only Payment source is not a Web dependency, but
                    # retain conservative selection of that package's changes.
                    result.add(image)
            if root not in old and root not in new:
                result.update(APP_IMAGES)
            continue
        # Unclassified repository inputs must never silently skip app builds.
        result.update(APP_IMAGES)
    return result

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--event', required=True)
    ap.add_argument('--base', default='')
    ap.add_argument('--head', required=True)
    ap.add_argument('--images', default='')
    ap.add_argument('--legacy-web', default='false')
    a = ap.parse_args()
    manual = set()
    if a.event == 'workflow_dispatch':
        requested = a.images.strip()
        if requested:
            chosen = set(IMAGES) if requested == 'all' else set(x.strip() for x in requested.split(','))
            if not chosen or not chosen <= IMAGES.keys():
                ap.error('images must be all or comma-separated web,accounts,runner,runtime,zoestorage,zoehosting')
        else:
            chosen = set(IMAGES) if a.legacy_web == 'true' else set(IMAGES) - {'web'}
    elif a.event == 'push':
        try:
            if not a.base or not a.base.strip('0'):
                raise ValueError('missing push base')
            paths = git('diff', '--name-only', '-z', '--no-renames', a.base, a.head).decode().strip('\0').split('\0')
            old, new = graph(a.base), graph(a.head)
            chosen = select([p for p in paths if p], old, new)
            manual = manual_candidates(paths, old, new)
        except (subprocess.CalledProcessError, ValueError, OSError) as error:
            print(f'Cannot classify push safely; building all images: {type(error).__name__}', file=sys.stderr)
            chosen = set(IMAGES)
            manual = {'zoemail','zoebuild'}
    else:
        ap.error('unsupported event')
    matrix = {'include': [{'image': i, 'repository': IMAGES[i][0], 'dockerfile': IMAGES[i][1]} for i in IMAGES if i in chosen]}
    if manual:
        print('::notice::Manual candidate builds required for ' + ', '.join(sorted(manual)))
    print('Selected:', ', '.join(sorted(chosen)) or 'none')
    with open(os.environ['GITHUB_OUTPUT'], 'a') as out:
        out.write('matrix=' + json.dumps(matrix, separators=(',', ':')) + '\n')
        out.write('has_images=' + ('true' if chosen else 'false') + '\n')

if __name__ == '__main__':
    main()
