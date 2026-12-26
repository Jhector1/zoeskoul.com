#!/usr/bin/env python3
"""Assemble a reviewed hosting bundle from canonical repo files, without duplicate source."""
import argparse
import gzip
import hashlib
import io
import pathlib
import re
import tarfile
import subprocess
import sys
import tempfile

HERE = pathlib.Path(__file__).resolve().parent
CONTROL = HERE.parent / 'publish-control'
# The currently enrolled hosted relay is an immutable, reviewed controller
# input, not the Runner's evolving verification relay. This release changes
# only Runner publication authorization; existing hosted sidecars must retain
# the identical installed closure. A future coordinated controller rollout
# must explicitly review its relay source and complete import inventory.
HOSTED_RELAY_PIN = '7e8560ac385da6311bedc630ba984936992339876abd54146389ab0977ae6485'
HOSTED_RELAY_SOURCE = HERE / 'deployment' / 'recovery-evidence' / 'standalonePostgresRelay.7e8560ac.ts'
# Exact installed import closure. No development controller, fixture, smoke CLI
# or source fallback can enter the production release archive.
CONTROLLER_FILES = frozenset((
    'dependency_transfer.py', 'fenced_state.py', 'hosted_application_http.py',
    'hosted_database_relay.mjs', 'publication_runtime.py', 'publication_state.py',
    'publication_http.py', 'production_database_runtime.py', 'production_gateway.py',
    'production_hosted_control.py', 'production_route_grants.py', 'production_runtime.py',
    'production_runtime_grants.py', 'standalonePostgresRelay.ts',
))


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
        if name not in CONTROLLER_FILES:
            raise ValueError('Unexpected controller file: ' + name)
        if name == 'standalonePostgresRelay.ts':
            if expected != HOSTED_RELAY_PIN:
                raise ValueError('Hosted relay upgrade requires coordinated controller review')
            source = HOSTED_RELAY_SOURCE
        else:
            source = CONTROL / name
        if source.is_symlink() or not source.is_file():
            raise ValueError('Missing or linked canonical file: ' + str(source))
        data = source.read_bytes()
        if hashlib.sha256(data).hexdigest() != expected:
            raise ValueError('Unreviewed controller change: ' + str(source))
        result[relative] = data
    if set(result) != {'CONTROLLER.sha256', 'install-hosting.sh'} | {'controller/' + n for n in CONTROLLER_FILES}:
        raise ValueError('Incomplete production controller inventory')
    return result


# Historical recovered closure is independent of the current candidate.
# These bytes are evidence for explicit offline reconstruction only and are
# never included in a normal controller archive or imported by a runtime.
RECOVERED_MANIFEST_SHA = '7bcea012fa2874d6ae74e371f6081629f34e7e8f2a22a1709b5bb6febcee2d82'
STATIC_REUSE_PREDECESSOR_MANIFEST_SHA = 'f3274e45073629ca1b996814a8e165eecd683bb8d94c9c07e47abf1ffcfe22f7'
STAGED_RECEIVER_PREDECESSOR_MANIFEST_SHA = 'bcdba81d5c6cee2ab16793c007f5e1e4020d25407a8a5310082b6289998a5284'
OCCUPIED_PREDECESSOR_OVERRIDES = {
    'controller/production_runtime.py': 'production_runtime.b6202639.py',
    'controller/publication_http.py': 'publication_http.5afd02df.py',
    'controller/production_gateway.py': 'production_gateway.c603f2b4.py',
    'controller/production_database_runtime.py': 'production_database_runtime.5d20f4a1.py',
    'controller/production_hosted_control.py': 'production_hosted_control.a02d14c1.py',
}
STAGED_RECEIVER_PREDECESSOR_OVERRIDES = {
    **OCCUPIED_PREDECESSOR_OVERRIDES,
    'controller/publication_runtime.py': 'publication_runtime.7c1e217e.py',
    'controller/publication_state.py': 'publication_state.096190ab.py',
    'controller/production_runtime.py': 'production_runtime.3c231750.py',
}
STATIC_REUSE_PREDECESSOR_OVERRIDES = {
    **STAGED_RECEIVER_PREDECESSOR_OVERRIDES,
    'controller/dependency_transfer.py': 'dependency_transfer.62895020.py',
    'controller/production_runtime.py': 'production_runtime.50eb44fa.py',
}
RECOVERED_OVERRIDES = {
    **STATIC_REUSE_PREDECESSOR_OVERRIDES,
    'controller/hosted_application_http.py': 'hosted_application_http.4eb79fb2.py',
    'controller/production_gateway.py': 'production_gateway.437866a7.py',
    'controller/production_route_grants.py': 'production_route_grants.60c78100.py',
    'controller/publication_http.py': 'publication_http.19ef0265.py',
}


def historical_contents(files, manifest_name, manifest_sha, overrides):
    evidence = HERE / 'deployment' / 'recovery-evidence'
    def read(name):
        source = evidence / name
        if source.is_symlink() or not source.is_file():
            raise ValueError('Historical recovery evidence missing or linked: ' + name)
        return source.read_bytes()
    manifest = read(manifest_name)
    if hashlib.sha256(manifest).hexdigest() != manifest_sha:
        raise ValueError('Historical recovered manifest mismatch')
    result = {**files, 'CONTROLLER.sha256': manifest}
    for line in manifest.decode('ascii').splitlines():
        expected, name = line.split('  ')
        if name in overrides:
            result[name] = read(overrides[name])
        elif name == 'controller/production_route_grants.py' and expected == '5848688e97e703840baee91423b3dc24a4d49a929a63a5ba5b486d6bc294b961':
            result[name] = read('production_route_grants.5848688e.py')
        if hashlib.sha256(result[name]).hexdigest() != expected:
            raise ValueError('Historical recovered source mismatch: ' + name)
    return result


def occupied_platform_redirect(files):
    # Validate the complete archived V15.6 predecessor, then replace one file.
    old = historical_contents(files, 'CONTROLLER.fff84ef3.sha256',
        'fff84ef3ea579e1060905daea4deea8ab19e15e7184ed4f209106742761ad6e6', {
            'controller/publication_http.py': 'publication_http.ac83a474.py',
            'controller/production_gateway.py': 'production_gateway.e440ea28.py',
        })
    gateway = 'controller/production_gateway.py'
    if hashlib.sha256(files[gateway]).hexdigest() != '7d2a1316589e75e7a480a5b835af38a9b7c2586508e284a072f2c4ff02b81a7c':
        raise ValueError('Occupied platform redirect gateway drift')
    old[gateway] = files[gateway]
    old['CONTROLLER.sha256'] = ''.join(
        hashlib.sha256(old[name]).hexdigest() + '  ' + name + '\n'
        for name in sorted(old) if name.startswith('controller/')).encode('ascii')
    return old


def recovered_contents(files):
    return historical_contents(files, 'CONTROLLER.7bcea012.sha256',
                               RECOVERED_MANIFEST_SHA, RECOVERED_OVERRIDES)


def static_reuse_predecessor_contents(files):
    return historical_contents(files, 'CONTROLLER.f3274e45.sha256',
                               STATIC_REUSE_PREDECESSOR_MANIFEST_SHA,
                               STATIC_REUSE_PREDECESSOR_OVERRIDES)


def staged_receiver_predecessor_contents(files):
    return historical_contents(files, 'CONTROLLER.bcdba81d.sha256',
                               STAGED_RECEIVER_PREDECESSOR_MANIFEST_SHA,
                               STAGED_RECEIVER_PREDECESSOR_OVERRIDES)


def retained_contents(files, gateway_source):
    """Reconstruct an *offline* historical bundle, never a serving fallback.

    The enrolled renewal control and recovered listener intentionally have
    different immutable identities. Only the exact reviewed gateway delta is
    reversible here, and the caller must separately pin the whole archive.
    """
    from deployment.forward_gateway_reconcile import (
        PREVIOUS_GATEWAY_SHA, CORRECTED_GATEWAY_SHA, corrected_pins,
    )
    name = 'controller/production_gateway.py'
    pins = {n: hashlib.sha256(raw).hexdigest() for n, raw in files.items()
            if n.startswith('controller/')}
    if pins.get(name) != CORRECTED_GATEWAY_SHA:
        raise ValueError('Retained bundle requires the exact recovered gateway closure')
    if hashlib.sha256(gateway_source).hexdigest() != PREVIOUS_GATEWAY_SHA:
        raise ValueError('Retained gateway source is not the reviewed predecessor')
    previous = {**pins, name: PREVIOUS_GATEWAY_SHA}
    if corrected_pins(previous, files[name]) != pins:
        raise ValueError('Retained gateway delta mismatch')
    current_manifest = ''.join(f'{h}  {n}\n' for n, h in sorted(pins.items())).encode('ascii')
    if files['CONTROLLER.sha256'] != current_manifest:
        raise ValueError('Retained gateway requires canonical sorted manifest')
    prior_manifest = ''.join(f'{h}  {n}\n' for n, h in sorted(previous.items())).encode('ascii')
    return {**files, name: gateway_source, 'CONTROLLER.sha256': prior_manifest}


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



def self_test(files, data):
    if archive(files) != data:
        raise ValueError('Non-deterministic production archive')
    with tempfile.TemporaryDirectory(prefix='zoebuild-hosting-package-') as tmp:
        root = pathlib.Path(tmp)
        # Only exact, internally produced names from the validated inventory.
        with tarfile.open(fileobj=io.BytesIO(data), mode='r:gz') as tar:
            if set(tar.getnames()) != set(files):
                raise ValueError('Unexpected archive inventory')
            for item in tar.getmembers():
                if not item.isfile() or tar.extractfile(item).read() != files[item.name]:
                    raise ValueError('Archive content mismatch')
        for name, content in files.items():
            target = root / name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(content)
        code = r"""
import ast, pathlib, sys
root = pathlib.Path(sys.argv[1])
sys.path.insert(0, str(root))
for path in root.glob('*.py'):
    ast.parse(path.read_text(), filename=str(path))
import production_runtime, production_gateway, production_hosted_control, publication_runtime
from fenced_state import FenceError
assert publication_runtime.ROOT is None, 'Unexpected default runtime root'
for name in ('pilot', 'control', 'hosted_control', 'hosted_gateway', 'hosted_fast_gateway', 'hosted_fenced_provider', 'hosted_committed_authority', 'publication_development', 'publication_image_smoke'):
    assert name not in sys.modules, 'Development dependency loaded: ' + name
for command in ('serve project-test', 'fenced-init project-test', 'install-grants project-test', 'worker project-test'):
    try: production_hosted_control.ssh_arguments(command)
    except FenceError: pass
    else: raise AssertionError('Forbidden SSH command admitted: ' + command)
assert production_gateway.PORT == 33109
print('ISOLATED_PRODUCTION_IMPORT_CLOSURE=PASS')
print('DEVELOPMENT_ENTRYPOINTS_EXCLUDED=PASS')
"""
        subprocess.run([sys.executable, '-I', '-B', '-c', code, str(root/'controller')], cwd=tmp, check=True)
    print('DETERMINISTIC_HOSTING_ARCHIVE=PASS')

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=pathlib.Path)
    parser.add_argument('--self-test', action='store_true')
    parser.add_argument('--occupied-platform-redirect', action='store_true')
    parser.add_argument('--retained-gateway-source', type=pathlib.Path,
                        help='Exact historical reviewed source, offline reconstruction only')
    parser.add_argument('--expected-bundle-sha256',
                        help='Previously reviewed retained archive digest (not a newly derived pin)')
    args = parser.parse_args()
    if bool(args.retained_gateway_source) != bool(args.expected_bundle_sha256):
        parser.error('retained source and reviewed archive digest must be supplied together')
    files = contents()
    if args.occupied_platform_redirect:
        if args.retained_gateway_source:
            parser.error('select one closure only')
        files = occupied_platform_redirect(files)
    if args.retained_gateway_source is not None:
        source = args.retained_gateway_source
        if source.is_symlink() or not source.is_file() or source.stat().st_size > 131072:
            raise ValueError('Invalid retained gateway source file')
        if not re.fullmatch(r'[0-9a-f]{64}', args.expected_bundle_sha256):
            raise ValueError('Invalid reviewed retained archive digest')
        files = retained_contents(recovered_contents(files), source.read_bytes())
    data = archive(files)
    if args.retained_gateway_source is not None:
        if hashlib.sha256(data).hexdigest() != args.expected_bundle_sha256:
            raise ValueError('Retained archive does not match reviewed bundle digest')
        print('HISTORICAL_RETAINED_BUNDLE=PASS OFFLINE_ONLY=YES')
    else:
        print('OCCUPIED_PLATFORM_REDIRECT_BUNDLE=YES' if args.occupied_platform_redirect else 'CANONICAL_HOSTING_SOURCE_BUNDLE=YES')
    if args.self_test:
        self_test(files, data)
        if args.retained_gateway_source is None and not args.occupied_platform_redirect:
            recovered = recovered_contents(files)
            # Verify exact historical closure independently of candidate pins.
            self_test(recovered, archive(recovered))
            print('HISTORICAL_RECOVERED_CLOSURE=PASS OFFLINE_ONLY=YES')
            occupied = historical_contents(files, 'CONTROLLER.cf8405dd.sha256',
                'cf8405dd941289ae447deba7ab1ef1c5418fa3f03ab37a64b490226598ac05a7',
                OCCUPIED_PREDECESSOR_OVERRIDES)
            self_test(occupied, archive(occupied))
            print('OCCUPIED_PREDECESSOR_CLOSURE=PASS OFFLINE_ONLY=YES')
            gateway_v155 = historical_contents(files, 'CONTROLLER.180392f6.sha256',
                '180392f65a801614eb7e951d0eef5b22cef511223528cca61fab621f99cad987', {
                    'controller/production_runtime.py': 'production_runtime.b6202639.py',
                    'controller/publication_http.py': 'publication_http.34fd66fc.py',
                    'controller/production_gateway.py': 'production_gateway.e440ea28.py',
                })
            self_test(gateway_v155, archive(gateway_v155))
            print('GATEWAY_V155_PREDECESSOR_CLOSURE=PASS OFFLINE_ONLY=YES')
            artifact_hotfix = historical_contents(files, 'CONTROLLER.fff84ef3.sha256',
                'fff84ef3ea579e1060905daea4deea8ab19e15e7184ed4f209106742761ad6e6', {
                    'controller/publication_http.py': 'publication_http.ac83a474.py',
                    'controller/production_gateway.py': 'production_gateway.e440ea28.py',
                })
            self_test(artifact_hotfix, archive(artifact_hotfix))
            print('ARTIFACT_HOTFIX_PREDECESSOR_CLOSURE=PASS OFFLINE_ONLY=YES')
            branding = historical_contents(files, 'CONTROLLER.d9d75172.sha256',
                'd9d751727d627acf2156e06c280202926a386c911bbe8478854451ee58ec2546', {
                    'controller/production_gateway.py': 'production_gateway.e440ea28.py',
                })
            self_test(branding, archive(branding))
            print('BRANDING_PREDECESSOR_CLOSURE=PASS OFFLINE_ONLY=YES')
            redirect = historical_contents(files, 'CONTROLLER.2e9ed331.sha256',
                '2e9ed33174483db55c5b75df26bdc60265fc67b9bb8f54df9cc9cd7295b88921', {})
            self_test(redirect, archive(redirect))
            print('PLATFORM_REDIRECT_PREDECESSOR_CLOSURE=PASS OFFLINE_ONLY=YES')
            predecessor = static_reuse_predecessor_contents(files)
            self_test(predecessor, archive(predecessor))
            print('STATIC_REUSE_PREDECESSOR_CLOSURE=PASS OFFLINE_ONLY=YES')
            staged_predecessor=staged_receiver_predecessor_contents(files)
            self_test(staged_predecessor, archive(staged_predecessor))
            print('STAGED_RECEIVER_PREDECESSOR_CLOSURE=PASS OFFLINE_ONLY=YES')
    print(f'HOSTING_CONTROLLER_SOURCE={len(CONTROLLER_FILES)}/{len(CONTROLLER_FILES)}_PASS')
    print('HOSTING_BUNDLE_SHA256=' + hashlib.sha256(data).hexdigest())
    if args.output is not None:
        with args.output.open('xb') as f:
            f.write(data)
        print('HOSTING_BUNDLE=' + str(args.output))
    print('HOSTING_SOURCE_PACKAGE=PASS')


if __name__ == '__main__':
    main()
