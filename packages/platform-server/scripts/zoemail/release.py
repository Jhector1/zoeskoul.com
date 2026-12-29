#!/usr/bin/env python3
"""Offline ZoeMail source and license inventory. No image, registry or host mutations."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import runpy
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[4]
SCOPE = '@zoeskoul/zoemail...'


def require(condition, reason):
    if not condition:
        raise SystemExit(reason)


def output(*args):
    return subprocess.check_output(args, cwd=ROOT, text=True).strip()


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def inventory():
    workspaces = json.loads(output('pnpm', '--filter', SCOPE, 'list', '--depth', '-1', '--json'))
    paths = sorted(Path(row['path']).resolve().relative_to(ROOT).as_posix() for row in workspaces)
    require('apps/zoemail' in paths and 'packages/db' in paths and
            all(p == 'apps/zoemail' or p.startswith('packages/') for p in paths), 'Unexpected workspace closure')
    licenses = json.loads(output('pnpm', '--filter', SCOPE, 'licenses', 'list', '--json'))
    rows = sorted({(item['name'], version, license_name)
                   for license_name, items in licenses.items() for item in items for version in item['versions']})
    require({'tsx','imapflow','mjml','next','grapesjs','nodemailer'} <= {row[0] for row in rows},
            'Dependency inventory incomplete')
    return paths, rows


def retention_check():
    # Synthetic inventory only. The canonical executor stays disabled for new host roles.
    policy = runpy.run_path(str(ROOT / 'zoe-infra/production/image_retention.py'))
    repo = 'example.invalid/zoemail'
    ids = ['sha256:' + str(i) * 64 for i in range(5)]
    images = [dict(Id=i, RepoDigests=[repo + '@' + i]) for i in ids]
    for accepted in (False, True):
        result = policy['plan'](repo, images, [ids[2]], [ids[0]], [ids[1]], [ids[3]], accepted=accepted)
        eligible = [row['image_id'] for row in result['images'] if row['action'] != 'keep']
        require(eligible == ([ids[4]] if accepted else []) and not result['deletion_performed']
                and not result['policy']['pruneVolumes'], 'Unexpected retention result')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, help='New private directory outside repository')
    args = parser.parse_args()
    os.chdir(ROOT)
    os.umask(0o077)
    require(output('pnpm','--version') == json.loads(Path('package.json').read_text())['packageManager'].split('@')[-1],
            'Package manager differs from the lockfile owner')
    require(sys.version_info >= (3, 11), 'Use Python 3.11 or later')
    retention_check()
    paths, rows = inventory()
    print(f'Retention rehearsal passed. {len(paths)} workspaces, {len(rows)} dependency version/license entries.')
    if not args.output:
        return
    require(not output('git', 'status', '--porcelain'), 'Clean checkout required')
    dest = args.output.resolve()
    require(not dest.is_relative_to(ROOT), 'Use an external destination')
    revision = output('git', 'rev-parse', 'HEAD')
    files = ['package.json','pnpm-lock.yaml','pnpm-workspace.yaml','tsconfig.base.json','.dockerignore', 'packages/ui-styles/colors.css', *paths,
             ':(exclude)apps/zoemail/tests/**', ':(exclude)apps/zoemail/vitest.config.ts']
    tracked = output('git','ls-files','--cached','--',*files).splitlines()
    require({'apps/zoemail/Dockerfile','packages/ui-styles/colors.css'} <= set(tracked) and
            not any(f.startswith('apps/zoemail/tests/') for f in tracked), 'Unexpected build inputs')
    require(not any(Path(f).name.startswith('.env') or f.endswith(('.pem','.key','.p12','.db'))
                    for f in tracked), 'Review private material before packaging')
    dest.mkdir(mode=0o700)
    archive = dest / 'source.tar'
    subprocess.run(['git','archive','--format=tar','--output',str(archive),revision,'--',*files],check=True)
    require(output('git', 'rev-parse', 'HEAD') == revision and not output('git','status','--porcelain'),
            'Checkout changed during packaging')
    manifest = dict(revision=revision, workspaces=paths, licenses=rows,
                    packageManager=json.loads(Path('package.json').read_text())['packageManager'],
                    lockfile=digest(Path('pnpm-lock.yaml')), source=digest(archive),
                    buildDefinition=digest(Path('apps/zoemail/Dockerfile')),
                    host=output('node','-p','process.platform+"-"+process.arch'))
    target = dest / 'manifest.json'
    target.write_text(json.dumps(manifest, sort_keys=True, indent=2)+'\n')
    print('source.tar',manifest['source'])
    print('manifest.json',digest(target))


if __name__ == '__main__':
    main()
