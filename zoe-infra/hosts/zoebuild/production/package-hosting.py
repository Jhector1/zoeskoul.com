#!/usr/bin/env python3
"""Assemble a reviewed hosting bundle from canonical repo files, without duplicate source."""
import argparse
import gzip
import hashlib
import io
import pathlib
import re
import tarfile

HERE = pathlib.Path(__file__).resolve().parent
REPO = HERE.parents[3]
CONTROL = HERE.parent / 'publish-control'
PILOT = HERE.parent / 'publish-pilot'


def contents():
    manifest = (HERE / 'CONTROLLER.sha256').read_bytes()
    result = {'CONTROLLER.sha256': manifest,
              'install-hosting.sh': (HERE / 'install-hosting.sh').read_bytes()}
    for line in manifest.decode('ascii').splitlines():
        match = re.fullmatch(r'([0-9a-f]{64})  controller/([A-Za-z0-9_]+\.(?:py|mjs|ts))', line)
        if not match:
            raise ValueError('Invalid controller manifest entry')
        expected, name = match.groups()
        relative = 'controller/' + name
        if relative in result:
            raise ValueError('Duplicate controller manifest entry')
        if name in ('pilot.py', 'dependency_transfer.py'):
            source = PILOT / name
        elif name == 'standalonePostgresRelay.ts':
            source = REPO / 'apps/runner/src/services/build' / name
        else:
            source = CONTROL / name
        if source.is_symlink() or not source.is_file():
            raise ValueError('Missing or linked canonical file: ' + str(source))
        data = source.read_bytes()
        if hashlib.sha256(data).hexdigest() != expected:
            raise ValueError('Unreviewed controller change: ' + str(source))
        result[relative] = data
    if len(result) != 20:
        raise ValueError('Expected 18 controller files and two installation files')
    return result


def archive(files):
    out = io.BytesIO()
    with gzip.GzipFile(fileobj=out, mode='wb', mtime=0, filename='') as gz:
        with tarfile.open(fileobj=gz, mode='w', format=tarfile.USTAR_FORMAT) as tar:
            for name, data in sorted(files.items()):
                entry = tarfile.TarInfo(name)
                entry.size = len(data)
                entry.mode = 0o755 if name == 'install-hosting.sh' else 0o644
                entry.mtime = 0
                tar.addfile(entry, io.BytesIO(data))
    return out.getvalue()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=pathlib.Path)
    args = parser.parse_args()
    files = contents()
    data = archive(files)
    print('HOSTING_CONTROLLER_SOURCE=18/18_PASS')
    print('HOSTING_BUNDLE_SHA256=' + hashlib.sha256(data).hexdigest())
    if args.output is not None:
        with args.output.open('xb') as f:
            f.write(data)
        print('HOSTING_BUNDLE=' + str(args.output))
    print('HOSTING_SOURCE_PACKAGE=PASS')


if __name__ == '__main__':
    main()
