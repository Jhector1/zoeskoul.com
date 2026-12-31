#!/usr/bin/env python3
"""Retire unqualified legacy mutation entry points on managed production hosts.

This is a refusal gate, not deployment admission. The native and fast release
controllers still own their existing lock and image-slot transaction. Staging
and development hosts without the canonical installation remain usable.
"""
import argparse
import json
from pathlib import Path
import socket
import sys

MANIFEST = Path(__file__).resolve().parent.parent / 'hosts/zoebuild/production/deployment/release-v1.json'
MARKERS = (Path('/etc/zoe-housekeeper'), Path('/usr/local/lib/zoe-housekeeper'))
WRITERS = ('web-deploy', 'web-migrate', 'runner-all', 'runner-zoebuild',
           'runner-pool', 'runner-legacy-migration')


def managed_host(host, manifest, markers=MARKERS):
    # A partial installation, dangling symlink or inaccessible marker is not
    # permission to use a legacy writer. Do not inspect configuration secrets.
    for marker in markers:
        try:
            marker.lstat()
        except FileNotFoundError:
            continue
        except OSError:
            return True
        return True
    hosts = manifest['HOSTS']
    if not isinstance(hosts, dict) or set(hosts) != {'web', 'infra'}:
        raise ValueError('invalid canonical host roster')
    names = set()
    addresses = set()
    for entry in hosts.values():
        if not isinstance(entry, list) or len(entry) != 2 or not all(isinstance(v, str) and v for v in entry):
            raise ValueError('invalid canonical host identity')
        names.add(entry[1].lower().rstrip('.'))
        addresses.add(entry[0])
    if len(names) != 2 or not isinstance(host, str) or not host:
        raise ValueError('invalid host identity')
    observed = host.lower().rstrip('.')
    # Also refuse the FQDN form of the canonical short hostname.
    return observed in addresses or observed in names or observed.split('.')[0] in names


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('writer', choices=WRITERS)
    args = parser.parse_args(argv)
    try:
        with MANIFEST.open(encoding='utf-8') as stream:
            manifest = json.load(stream)
        if managed_host(socket.gethostname(), manifest):
            print('LEGACY_PRODUCTION_WRITER_REFUSED=' + args.writer,
                  'Use a qualified canonical release controller; no legacy mutation authorized.',
                  file=sys.stderr)
            return 1
    except (OSError, ValueError, KeyError, TypeError) as exc:
        print('LEGACY_WRITER_HOST_SCOPE_UNVERIFIED=' + type(exc).__name__, file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
