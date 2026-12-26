#!/usr/bin/env python3
"""Operator for exact occupied controller transitions, including V16d.2 platform redirects.

No app/Runner/image/DB change. Both host deployment locks, independent renewal,
exact admitted and committed state, and the canonical occupied gateway switch
are mandatory. A plan is not authorization; --deploy requires its exact hash.
An uncertain switch is never replayed or reversed by this shortcut.
"""
import argparse
import contextlib
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import select
import shlex
import subprocess
import sys
import tempfile
import time
import zipfile

from fast_app_rollout import (DEPLOYMENT, FAST_ROLLOUT, OPERATOR_ONLY_PATHS,
                              application_paths, default_repo, git, ancestor,
                              build_receipt, need)

HEX = re.compile(r'[a-f0-9]{64}')
SHA = re.compile(r'[a-f0-9]{40}')
UUID = re.compile(r'[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}')
HERE = Path(__file__).resolve().parent
MAX_PACKAGE = 2 * 1024 * 1024
MAX_FRAME = 2 * 1024 * 1024


def sha(data):
    return hashlib.sha256(data).hexdigest()


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(',', ':')).encode()


def safe_reason(exc):
    return str(exc) if isinstance(exc, RuntimeError) and re.fullmatch(r'[A-Za-z0-9_.:-]{1,220}', str(exc)) else type(exc).__name__


def admissions(values):
    result = {}
    for value in values:
        project, sep, operation = value.partition('=')
        need(sep and re.fullmatch(r'[A-Za-z0-9_-]{4,128}', project) and
             UUID.fullmatch(operation) and project not in result,
             'HOSTING_FAST_ADMISSION_SCOPE')
        result[project] = operation
    need(0 < len(result) <= 16, 'HOSTING_FAST_ADMISSION_REQUIRED')
    return result


def plan_hash(request, configuration, web, infra, package_sha):
    # No wall-clock or renewable lease times in this approval. Configuration,
    # immutable sources, exact container identities, admissions, and gateway
    # identity are re-read under both deployment locks on every invocation.
    return sha(canonical({'schema': 1, 'request': request,
                          'configuration': configuration, 'web': web,
                          'infra': infra, 'package': package_sha}))


def plan_fingerprints(request, configuration, web, infra, package_sha):
    """Explain approval drift without exposing live state or private files.

    The approval remains the hash of the full original plan. These component
    hashes are diagnostic only, not an alternative authorization mechanism.
    """
    return {
        'request': sha(canonical(request)),
        'configuration': sha(canonical(configuration)),
        'package': package_sha,
        'web': sha(canonical(web)),
        'webServices': {key: sha(canonical(value)) for key, value in sorted(web.items())},
        'infra': sha(canonical(infra)),
        'infraFields': {key: sha(canonical(value)) for key, value in sorted(infra.items())},
    }


def package(repo, bundle, target, modules):
    d = repo / DEPLOYMENT
    sources = {name: d / name for name in modules}
    sources.update({'release-v1.json': d / 'release-v1.json',
                    'v154-hosting.tar.gz': bundle,
                    'fast_hosting_upgrade.py': repo / FAST_ROLLOUT / 'fast_hosting_upgrade.py',
                    'fast_app_rollout.py': repo / FAST_ROLLOUT / 'fast_app_rollout.py'})
    with zipfile.ZipFile(target, 'x', zipfile.ZIP_DEFLATED) as z:
        for name, path in sorted(sources.items()):
            need(path.is_file() and not path.is_symlink() and
                 re.fullmatch(r'[A-Za-z0-9_.-]+', name), 'HOSTING_FAST_PACKAGE_SCOPE')
            # Deterministic archive bytes: --plan and --deploy pin the same code.
            item = zipfile.ZipInfo(name)
            item.compress_type = zipfile.ZIP_DEFLATED
            z.writestr(item, path.read_bytes())
    need(target.stat().st_size <= MAX_PACKAGE, 'HOSTING_FAST_PACKAGE_SIZE')
    return sha(target.read_bytes()), sorted(sources)


# No repository checkout, dependency install or executable download on either
# host. The operator's exact package is transferred using pinned SSH host keys,
# verified in root's private temporary directory, and imported in isolation.
BOOTSTRAP = r'''import hashlib,io,json,os,pathlib,pwd,re,runpy,stat,sys,tempfile,zipfile
path,pin,names,*args=sys.argv[1:];os.umask(0o077)
def need(ok,msg):
    if not ok:raise RuntimeError(msg)
need(os.geteuid()==0 and re.fullmatch(r'/tmp/zb-fast-hosting\.[A-Za-z0-9]{8}/package\.zip',path),'HOSTING_FAST_REMOTE_PATH')
p=pathlib.Path(path);uid=pwd.getpwnam('deploy').pw_uid;s=p.parent.lstat()
need(stat.S_ISDIR(s.st_mode) and s.st_uid==uid and not s.st_mode&0o077,'HOSTING_FAST_REMOTE_DIRECTORY')
fd=os.open(p,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
with os.fdopen(fd,'rb') as f:
 s=os.fstat(f.fileno());need(stat.S_ISREG(s.st_mode) and s.st_uid==uid and s.st_nlink==1 and 0<s.st_size<=2097152,'HOSTING_FAST_REMOTE_FILE')
 raw=f.read(2097153)
need(len(raw)<=2097152 and hashlib.sha256(raw).hexdigest()==pin,'HOSTING_FAST_REMOTE_PIN')
with tempfile.TemporaryDirectory(prefix='zb-fast-hosting-root-') as temp:
 d=pathlib.Path(temp)
 with zipfile.ZipFile(io.BytesIO(raw)) as z:
  members=z.infolist();expected=json.loads(names)
  need(len(members)==len(expected) and sorted(x.filename for x in members)==expected and sum(x.file_size for x in members)<=8000000,'HOSTING_FAST_REMOTE_CLOSURE')
  for item in members:
   need(re.fullmatch(r'[A-Za-z0-9_.-]+',item.filename) and item.filename not in ('.','..') and not item.is_dir(),'HOSTING_FAST_REMOTE_MEMBER')
   (d/item.filename).write_bytes(z.read(item))
 sys.path.insert(0,temp);sys.argv=[str(d/'fast_hosting_upgrade.py'),'--remote',pin,*args]
 runpy.run_path(sys.argv[0],run_name='__main__')
'''


class Channel:
    def __init__(self, reader, writer):
        self.reader, self.writer = reader, writer
        self.buffer = bytearray()

    def send(self, value):
        raw = canonical(value) + b'\n'
        need(len(raw) <= MAX_FRAME, 'HOSTING_FAST_FRAME_SIZE')
        self.writer.write(raw)
        self.writer.flush()

    def receive(self, timeout=1800):
        deadline = time.monotonic() + timeout
        while b'\n' not in self.buffer:
            left = deadline - time.monotonic()
            need(left > 0 and select.select([self.reader], [], [], left)[0],
                 'HOSTING_FAST_PEER_TIMEOUT')
            chunk = os.read(self.reader.fileno(), 65536)
            need(chunk, 'HOSTING_FAST_PEER_DISCONNECTED')
            self.buffer.extend(chunk)
            need(len(self.buffer) <= MAX_FRAME, 'HOSTING_FAST_FRAME_SIZE')
        line, _, rest = self.buffer.partition(b'\n')
        self.buffer = bytearray(rest)
        result = json.loads(line)
        need(isinstance(result, dict), 'HOSTING_FAST_FRAME_FORMAT')
        return result


def prepared(engine, a, m, role, pin):
    need(HEX.fullmatch(pin), 'HOSTING_FAST_PREPARED_PIN')
    path = engine.BASE / 'update-prepared' / (pin + '.json')
    a.safe_root(path.parent, True)
    a.safe_root(path)
    doc = engine.read(path)
    need(sha(canonical(doc)) == pin and doc['role'] == role and
         doc['host'] == m['HOSTS'][role][1] and
         doc['baseline_manifest_sha256'] == sha(canonical(m)) and
         doc['activation_authorized'] is False, 'HOSTING_FAST_PREPARED_SCOPE')
    return doc


def checked_transition(a, cfg, bundle):
    policy = cfg['runtime_policy']
    target = a.v154_controller_policy(policy['v154_controller_transition'])
    db = a.database_rollout_policy(policy['database_rollout'])
    need(sha(bundle.read_bytes()) == target['bundle_sha256'], 'HOSTING_FAST_BUNDLE_PIN')
    return target, db


LIVE_REVISION = 'bb4fd3b43477ea5051f8de070d1aeaf050078895'
LIVE_APP = 'ghcr.io/jhector1/zoeskoul-zoebuild@sha256:03f4e5d49c360e4902903e2d0bc3dd0fa27996cf3b9449bfc8a069c6fca9cefd'
LIVE_RUNNER = 'ghcr.io/jhector1/zoeskoul-runner@sha256:352c8e7502314a30f66695392bbbc4a8fefdb8ae12dd0790ed4138d466508249'
GLOBAL_COMPOSE_SHA = '9ce57bf99fd84b4dad8a2fdbd553b487aa2160f66ddb99301b4a52479a2afc32'
CANARY = Path('/var/lib/zoebuild-deploy/direct-rollouts/oj-canary-589pw56z/toolchain.json')


REDIRECT_BASELINE = '46e55e1eba281b552c9151d6d7ec45577d1d40a2'


def runner_baseline(c, wp, runner_image=LIVE_RUNNER, revision=LIVE_REVISION):
    row = c.inspect(c.D,'container','zoebuild-runner-runner-1')
    image = c.inspect(c.D,'image',runner_image)
    cfg = row['Config']
    files = cfg['Labels']['com.docker.compose.project.config_files'].split(',')
    toolchain = sorted(x for x in cfg['Env'] if x.startswith(('ZOEBUILD_BUILD_TOOLCHAIN=',
                       'ZOEBUILD_PREVIEW_TOOLCHAIN=', 'ZOEBUILD_OJ_PREVIEW_PROJECTS=')))
    # Global preview selection no longer depends on a project canary. Pin
    # every retained layer and still enforce the historical pin if present.
    layers = [(name,c.file_digest(Path(name))) for name in files]
    need(all(Path(name).is_absolute() and re.fullmatch('[a-f0-9]{64}',digest or '') for name,digest in layers)
         and len(set(files))==len(files),'HOSTING_RUNNER_COMPOSE_DRIFT')
    need(str(CANARY) in files or layers[0][1]==GLOBAL_COMPOSE_SHA,'HOSTING_RUNNER_COMPOSE_DRIFT')
    need(row['State']['Running'] and not row['State']['Restarting'] and
         cfg['Image']==runner_image and runner_image in image['RepoDigests'] and row['Image']==image['Id'] and
         image['Config']['Labels']['org.opencontainers.image.revision']==revision and
         (str(CANARY) not in files or dict(layers)[str(CANARY)]=='39ef6d13002c764266599a6b8511f77a62a79112a45e8746726864392d92b97b') and
         [v for v in toolchain if not v.startswith('ZOEBUILD_OJ_PREVIEW_PROJECTS=')]==
         ['ZOEBUILD_BUILD_TOOLCHAIN=vite','ZOEBUILD_PREVIEW_TOOLCHAIN=oj'] and
         len(toolchain) in (2,3),'HOSTING_RUNNER_TOOLCHAIN_DRIFT')
    return {'identity':wp.identity(row),'overlays':sha(canonical(layers)),'toolchains':sha(canonical(toolchain))}


def live_renewal(gw, *, platform=False):
    digest='b2bd24a44046f4d6ca4bfdfa137e21ddf1a239988520d6aa071c84abaa1be35b'
    return {'renewalImage':'ghcr.io/jhector1/zoeskoul-zoebuild@sha256:'+digest,
            'renewalRevision':'0165a2c5ff5b98ddc73d6904a7d1d52c45bbc38f',
            'routes':1,'routeCoverage':gw.occupied_route_coverage(gw.a.OCCUPIED_PLATFORM_REDIRECT) if platform else gw.OCCUPIED_ROUTES,
            'serviceIdentity':{'id':'193d1732093b39fdd4d2d0667ea5da4a1b5c25e2fe3e1bc1646a30b26c837ff4',
                'image_id':'sha256:'+digest,'started_at':'2026-12-24T22:52:02.619218439Z','restart_count':0}}


def remote_main(package_sha, role, mode, request_raw, approved):
    import socket
    import activation as a
    import checks as c
    import deploy as engine
    import hosting_upgrade as h
    import renewal_coordinator as rc
    import renewal_enrollment as en
    import renewal_gateway_transition as gw
    import renewal_owner_transition as owner
    import renewal_web_proof as wp
    import cutover_coordinator as co
    import pre_migration_recovery as recovery

    request = json.loads(request_raw)
    need(role in ('web', 'infra') and mode in ('plan', 'deploy') and
         set(request) in ({'web_prepared', 'infra_prepared', 'revision', 'image', 'admissions'},
                          {'web_prepared', 'infra_prepared', 'revision', 'image', 'admissions', 'gateway'},
                          {'web_prepared', 'infra_prepared', 'revision', 'image', 'admissions', 'gateway', 'runner'}),
         'HOSTING_FAST_REQUEST_SCOPE')
    need((mode == 'plan' and not approved) or (mode == 'deploy' and HEX.fullmatch(approved)),
         'HOSTING_FAST_PLAN_APPROVAL_REQUIRED')
    need(SHA.fullmatch(request['revision']) and re.fullmatch(
        r'ghcr\.io/jhector1/zoeskoul-zoebuild@sha256:[a-f0-9]{64}', request['image']),
        'HOSTING_FAST_APPLICATION_SCOPE')
    wire = Channel(sys.stdin.buffer, sys.stdout.buffer)
    # Canonical helpers can print status; only protocol frames go to stdout.
    sys.stdout = sys.stderr
    m = engine.manifest(HERE / 'release-v1.json')
    need(os.geteuid() == 0 and socket.gethostname() == m['HOSTS'][role][1],
         'HOSTING_FAST_HOST_IDENTITY')
    os.umask(0o077)
    c.configure(m)
    a.safe_root(engine.BASE, True)
    fd = engine.lock(engine.BASE / 'deployment.lock')
    work = None
    controller_intent = False
    state = {'schema': 1, 'role': role, 'request': request, 'plan_sha256': approved,
             'package_sha256': package_sha, 'phase': 'ready', 'events': []}

    def journal_start():
        nonlocal work
        folder = engine.BASE / 'direct-rollouts'
        folder.mkdir(mode=0o700, exist_ok=True)
        a.safe_root(folder, True)
        work = Path(tempfile.mkdtemp(prefix='fast-hosting-' + role + '-', dir=folder))
        a.safe_root(work, True)
        engine.atomic(work / 'journal.json', state)
        print('HOSTING_FAST_JOURNAL=' + str(work / 'journal.json'), flush=True)

    def phase(value):
        state['phase'] = value
        engine.atomic(work / 'journal.json', state)

    def record(event, detail):
        state['events'].append({'event': event, 'detail': detail, 'at': engine.now()})
        engine.atomic(work / 'journal.json', state)
        print('HOSTING_FAST_EVENT=' + role + ':' + event, flush=True)

    def ask(op, **kw):
        wire.send({'op': op, **kw})
        value = wire.receive()
        need(value.get('ok') is True, 'HOSTING_FAST_WEB_PROOF_FAILED:' + op)
        return value.get('value')

    def row(name):
        return c.inspect(c.D, 'container', name)

    def run(*args, timeout=120):
        subprocess.run(list(args), check=True, stdin=subprocess.DEVNULL,
                       stdout=sys.stderr, timeout=timeout)

    try:
        bundle = HERE / 'v154-hosting.tar.gz'
        manual = request['web_prepared'] is None
        artifact_hotfix = request.get('gateway')=='v156'
        platform = request.get('gateway')=='platform-redirect'
        need('gateway' not in request or (manual and (artifact_hotfix or platform)), 'HOSTING_ARTIFACT_HOTFIX_SCOPE')
        retained_runner = request.get('runner',LIVE_RUNNER)
        def checked_runner():
            return runner_baseline(c,wp,retained_runner,request['revision'])
        if manual:
            if platform:
                need(request['revision']==REDIRECT_BASELINE and request['infra_prepared'] is None and
                     request['admissions']=={} and isinstance(request.get('runner'),str) and
                     re.fullmatch(r'ghcr\.io/jhector1/zoeskoul-runner@sha256:[a-f0-9]{64}',retained_runner),
                     'HOSTING_PLATFORM_REDIRECT_SCOPE')
            else:
                need(request == dict(revision=LIVE_REVISION,image=LIVE_APP,web_prepared=None,
                                     infra_prepared=None,admissions={},**({'gateway':'v156'} if artifact_hotfix else {})), 'HOSTING_MANUAL_SCOPE')
            cfg = {'manualRevision':request['revision'],'retainedRunner':retained_runner,'renewal':live_renewal(gw,platform=platform)}
            db = cfg['renewal']
            target = {'bundle_sha256':sha(bundle.read_bytes()), 'controller_pins':a.OCCUPIED_PLATFORM_REDIRECT if platform else gw.ARTIFACT_HOTFIX_NEXT if artifact_hotfix else gw.OCCUPIED_NEXT}
            if role == 'infra':
                runner = checked_runner()
        else:
            doc = prepared(engine, a, m, role, request[role + '_prepared'])
            cfg = doc['release']
            target, db = checked_transition(a, cfg, bundle)
        configuration = sha(canonical(cfg))
        if role == 'web':
            names = (co.WEB, co.WORKER, co.AUTH)
            rows = {name: row(name) for name in names}
            baseline = {}
            for name, item in rows.items():
                wp.live(item)
                labels = item['Config']['Labels']
                image = c.inspect(c.D, 'image', request['image'])
                need(labels['com.docker.compose.project'] == 'zoebuild-web' and
                     labels['com.docker.compose.service'] == name.removeprefix('zoebuild-web-').removesuffix('-1') and
                     item['Config']['Image'] == request['image'] and request['image'] in image['RepoDigests'] and
                     item['Image'] == image['Id'] and image['Config']['Labels']['org.opencontainers.image.revision'] == request['revision'],
                     'HOSTING_FAST_WEB_IMAGE_SCOPE')
                policy = item['HostConfig']['RestartPolicy']
                recovery.policy_value(policy)
                baseline[name] = {'identity': wp.identity(item), 'restart_policy': policy}
            # The independently running renewer is not stopped or replaced.
            env = en.env_from_worker(rows[co.WORKER], m['PLATFORM_SYSTEM_ID'])
            fence_manifest = {**m, 'SERVICES': {n: {'id': rows[n]['Id'], 'image_id': rows[n]['Image']} for n in names}}

            def proof():
                options = {} if manual else dict(database_count=len(db['databaseCoverage']['projects']),
                                                 database_coverage=db['databaseCoverage']['sha256'])
                return rc.retained_probe_retry(db['renewalImage'], db['renewalRevision'], env,
                    db['serviceIdentity'], db['routes'], db['routeCoverage'],
                    **options)

            def guard():
                need(state['phase'] in ('fenced', 'mutation-authorized'), 'HOSTING_FAST_WEB_NOT_FENCED')
                need(all(co.stopped(co.old_row(fence_manifest, n)) for n in names), 'HOSTING_FAST_WEB_FENCE_DRIFT')
                wp.live(row(wp.SERVICE))
                need(wp.identity(row(wp.SERVICE)) == db['serviceIdentity'], 'HOSTING_FAST_RENEWAL_IDENTITY')

            def reopen():
                guard()
                phase('reopening')
                for name in reversed(names):
                    original = co.old_row(fence_manifest, name)
                    need(co.stopped(original), 'HOSTING_FAST_REOPEN_SCOPE')
                    record('web-start-intent', {'name': name, 'id': original['Id']})
                    run(*c.D, 'start', original['Id'])
                    deadline = time.monotonic() + 180
                    while True:
                        current = co.old_row(fence_manifest, name)
                        need(current['State']['Running'], 'HOSTING_FAST_REOPEN_EXITED')
                        if current['State'].get('Health', {}).get('Status') == 'healthy':
                            wp.live(current)
                            break
                        need(time.monotonic() < deadline, 'HOSTING_FAST_REOPEN_HEALTH')
                        time.sleep(2)
                    policy = baseline[name]['restart_policy']
                    run(*c.D, 'update', '--restart=' + recovery.policy_value(policy), original['Id'])
                    need(co.old_row(fence_manifest, name)['HostConfig']['RestartPolicy'] == policy,
                         'HOSTING_FAST_RESTART_POLICY_DRIFT')
                    record('web-started', {'name': name, 'id': original['Id']})
                phase('reopened')

            proof()
            wire.send({'ready': True, 'configuration': configuration, 'baseline': baseline})
            while True:
                message = wire.receive()
                op = message.get('op')
                if op == 'proof':
                    value = proof()
                elif op == 'fence':
                    need(mode == 'deploy' and state['phase'] == 'ready' and message.get('plan_sha256') == approved,
                         'HOSTING_FAST_WEB_PLAN_SCOPE')
                    # No stop while the original Web baseline is drifting.
                    need(all(wp.identity(row(n)) == baseline[n]['identity'] and
                         row(n)['HostConfig']['RestartPolicy'] == baseline[n]['restart_policy'] for n in names),
                         'HOSTING_FAST_WEB_BASELINE_DRIFT')
                    proof()
                    state['baseline'] = baseline
                    journal_start()
                    phase('fence-intent')
                    for name in names:
                        co.stop_old(fence_manifest, name, record)
                    phase('fenced')
                    guard()
                    value = True
                elif op == 'check':
                    guard(); value = True
                elif op == 'mutation':
                    guard()
                    need(state['phase'] == 'fenced', 'HOSTING_FAST_MUTATION_SCOPE')
                    phase('mutation-authorized'); value = True
                elif op == 'finish':
                    need(mode == 'deploy' and state['phase'] == 'mutation-authorized', 'HOSTING_FAST_FINISH_SCOPE')
                    guard(); proof(); reopen(); wire.send({'ok': True}); return
                elif op == 'abort':
                    # Only before any controller mutation AND after an exact
                    # successful fence; never reopen on a partially failed stop.
                    need(state['phase'] in ('ready', 'fenced'), 'HOSTING_FAST_ABORT_SCOPE')
                    if state['phase'] == 'fenced':reopen()
                    wire.send({'ok': True}); return
                elif op == 'hold':
                    if work is not None:phase('controller-outcome-unconfirmed')
                    wire.send({'ok': True}); return
                else:
                    raise RuntimeError('HOSTING_FAST_UNKNOWN_WEB_OPERATION')
                wire.send({'ok': True, 'value': value})
        else:
            def snapshot():
                if manual:
                    return h.retained_platform_snapshot(c,m,verify=True)
                return rc.existing_infra(c,m,cfg)

            with contextlib.nullcontext() if manual else h.reviewed_dormant_admissions(request['admissions']):
                expected = snapshot()
                if manual:
                    selected = gw.occupied_successor(expected, target['controller_pins'])
                    publisher,_ = a.rootless(c,'zoebuild-publish')
                    prior = Path(expected['controller'])
                    auth = Path(publisher.pw_dir)/'.ssh/authorized_keys'
                    original = auth.read_bytes()
                    need(h.rewrite_control_keys(h.rewrite_control_keys(original,str(prior),str(selected)),
                          str(selected),str(prior))==original and b'--ssh-renewal"' in original and
                          h.safe_file(prior/'production_hosted_control.py',(0,)).st_mode & 0o777 == 0o644,
                          'HOSTING_OCCUPIED_KEYS')
                    gw.control.fresh_grants(publisher,prior,expected['active'])
                else:
                    need(expected['controllerPins'] == a.RPC_TRANSPORT_PRIOR_PINS and
                         expected['active'] == doc['evidence']['retained_hosting']['active'], 'HOSTING_FAST_RETAINED_SELECTION_DRIFT')
                    selected = gw.static_reuse_successor(expected, target['controller_pins'], db)
                need(owner.marker() == b'independent\n', 'HOSTING_FAST_RENEWAL_OWNER')
                files=h.bundle_files(bundle, {**m, 'BUNDLE_SHA': target['bundle_sha256']},
                               {'controller_pins': target['controller_pins'], 'new_controller': str(selected)})
                if artifact_hotfix or platform:
                    gw.verify_artifact_hotfix_candidate(publisher,files,expected)
                if os.path.lexists(selected):
                    need(h.old_controller_pins(selected) == target['controller_pins'] and
                         h.safe_file(selected / 'production_hosted_control.py', (0,)).st_mode & 0o777 == 0o600,
                         'HOSTING_FAST_CANDIDATE_PRIOR_ATTEMPT_REVIEW')
                gw.preflight(c, m, expected)
                web = ask('configuration', value=configuration)
                rc.retained_active_proof(cfg, expected['active'], ask('proof'), db['serviceIdentity'])
                if manual:
                    web = {**web,'retainedRunner':runner,'renewal':db}
                digest = plan_hash(request, configuration, web, expected, package_sha)
                wire.send({'plan': digest, 'controller': expected['controller'], 'candidate': str(selected),
                           'containers': len(expected['containers']), 'active': len(expected['active']),
                           'admissions': len(request['admissions']),
                           'fingerprints': plan_fingerprints(request, configuration, web, expected, package_sha)})
                if mode == 'plan':wire.send({'done': True});return
                need(digest == approved, 'HOSTING_FAST_REVIEWED_PLAN_DRIFT')
                journal_start()
                record('reviewed-plan', {'plan_sha256': digest, 'snapshot': expected})
                need(ask('fence', plan_sha256=digest) is True, 'HOSTING_FAST_WEB_FENCE')

                def guard():
                    need(ask('check') is True and owner.marker() == b'independent\n', 'HOSTING_FAST_WEB_FENCE_DRIFT')

                guard()
                if manual:need(checked_runner()==runner,'HOSTING_RUNNER_DRIFT')
                need(snapshot() == expected, 'HOSTING_FAST_RETAINED_STATE_CHANGED_DURING_FENCE')
                rc.retained_active_proof(cfg, expected['active'], ask('proof'), db['serviceIdentity'])
                phase('controller-intent')
                controller_intent = True
                need(ask('mutation') is True, 'HOSTING_FAST_MUTATION_ACK')
                result = gw.switch_redirect_protocol(c, m, expected, Path(expected['controller']),
                    expected['controllerPins'], target['controller_pins'], bundle, target['bundle_sha256'],
                    work, guard, record, database_rollout=None if manual else db)
                if manual:
                    need(result['after']==snapshot() and result['prior_control_revoked'] and
                         result['customer_containers_replaced'] is False and checked_runner()==runner,
                         'HOSTING_OCCUPIED_RESULT_DRIFT')
                else:
                    rc.redirect_selected(c, m, cfg, expected, result)
                rc.retained_active_proof(cfg, expected['active'], ask('proof'), db['serviceIdentity'])
                engine.atomic(work / 'controller-receipt.json', result)
                phase('controller-passed')
                wire.send({'done': True})
    except BaseException as exc:
        if work is not None:
            state['failure'] = safe_reason(exc)
            engine.atomic(work / 'journal.json', state)
        if role == 'infra':
            # Explicit terminal evidence only: EOF alone cannot establish
            # whether a mutating command was sent or accepted.
            with contextlib.suppress(Exception):
                wire.send({'failed': True, 'before_mutation': not controller_intent, 'reason': safe_reason(exc)})
        raise
    finally:
        os.close(fd)


def relay(web, infra, mode):
    """Both locks live until peers finish; no unknown mutation is retried."""
    wp = Channel(web.stdout, web.stdin)
    ip = Channel(infra.stdout, infra.stdin)
    fenced = False
    fence_confirmed = False
    clean_infra_failure = False
    mutation = False
    completed = False
    try:
        ready = wp.receive()
        need(ready.get('ready') is True, 'HOSTING_FAST_WEB_NOT_READY')
        while True:
            message = ip.receive()
            if message.get('done') is True:
                need(infra.wait(timeout=60) == 0, 'HOSTING_FAST_INFRA_EXIT_UNCONFIRMED')
                need(mode == 'plan' or mutation, 'HOSTING_FAST_MUTATION_NOT_PROVEN')
                wp.send({'op': 'finish' if mode == 'deploy' else 'abort'})
                need(wp.receive().get('ok') is True and web.wait(timeout=60) == 0, 'HOSTING_FAST_WEB_FINISH_UNCONFIRMED')
                completed = True
                return
            if message.get('failed') is True:
                clean_infra_failure = message.get('before_mutation') is True and infra.wait(timeout=60) != 0 and not mutation
                reason = message.get('reason', '')
                need(isinstance(reason, str) and re.fullmatch(r'[A-Za-z0-9_.:-]{1,220}', reason), 'HOSTING_FAST_FAILURE_FORMAT')
                raise RuntimeError(reason)
            if 'plan' in message:
                print('HOSTING_FAST_PLAN_SHA256=' + message['plan'], flush=True)
                print('HOSTING_FAST_PLAN=' + json.dumps({k:v for k,v in message.items() if k not in ('plan', 'fingerprints')}, sort_keys=True), flush=True)
                if 'fingerprints' in message:
                    print('HOSTING_FAST_PLAN_COMPONENTS=' + json.dumps(message['fingerprints'], sort_keys=True), flush=True)
                continue
            op = message.get('op')
            if op == 'configuration':
                ip.send({'ok': message['value'] == ready['configuration'], 'value': ready['baseline']})
            elif op in ('proof', 'fence', 'check', 'mutation'):
                # Mark intent before sending, not after acknowledgment.
                if op == 'fence':fenced = True
                if op == 'mutation':mutation = True
                wp.send(message)
                answer = wp.receive()
                if op == 'fence':fence_confirmed = answer.get('ok') is True and answer.get('value') is True
                ip.send(answer)
            else:
                raise RuntimeError('HOSTING_FAST_UNEXPECTED_PEER_FRAME')
    finally:
        if not completed:
            with contextlib.suppress(Exception):infra.stdin.close()
            with contextlib.suppress(subprocess.TimeoutExpired):infra.wait(timeout=180)
            # If either fence or controller writes may be incomplete, leave
            # the exact original services fenced and retain both journals.
            safely_aborted = False
            if web.poll() is None:
                with contextlib.suppress(Exception):
                    can_abort = (not fenced and not mutation and infra.poll() is not None) or (
                        fence_confirmed and clean_infra_failure and not mutation)
                    wp.send({'op': 'abort' if can_abort else 'hold'})
                    answer = wp.receive(timeout=300)
                    safely_aborted = can_abort and answer.get('ok') is True and web.wait(timeout=60) == 0
            if (fenced or mutation) and not safely_aborted:
                print('HOSTING_FAST_RECOVERY_REQUIRED=YES DO_NOT_REPLAY_OR_REOPEN_BLINDLY=YES', file=sys.stderr, flush=True)
            elif fence_confirmed and safely_aborted:
                print('HOSTING_FAST_PRE_MUTATION_ABORT=PASS ORIGINAL_WEB_SERVICES_REOPENED=YES', file=sys.stderr, flush=True)


def main():
    if sys.argv[1:2] == ['--remote']:
        return remote_main(*sys.argv[2:])
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--plan', action='store_true', help='Read-only two-host plan (default)')
    mode.add_argument('--deploy', action='store_true', help='Switch the exact reviewed occupied controller')
    mode.add_argument('--rollback', action='store_true', help='Report occupied-transition recovery limitation; no mutation')
    parser.add_argument('--repo', type=Path, default=default_repo())
    parser.add_argument('--revision', default='HEAD', help='Current deployed build receipt for the selected transition')
    gateway_mode=parser.add_mutually_exclusive_group()
    gateway_mode.add_argument('--gateway-v155', action='store_true', help='Exact occupied static gateway and manual V15.5 image baseline')
    gateway_mode.add_argument('--gateway-v156', action='store_true', help='Exact artifact integrity hotfix from the deployed V15.5 gateway')
    gateway_mode.add_argument('--platform-redirect', action='store_true', help='Only the V15.6 gateway on the verified V16d.1 application and Runner receipt')
    parser.add_argument('--web-prepared', help='Exact existing reviewed V15.4 Web preparation receipt')
    parser.add_argument('--infra-prepared', help='Exact existing reviewed V15.4 Infra preparation receipt')
    parser.add_argument('--admission', action='append', default=[], metavar='PROJECT=OPERATION')
    parser.add_argument('--plan-sha', help='Exact previous --plan output; required for --deploy')
    parser.add_argument('--accept-forward-recovery', action='store_true', help='Acknowledge that occupied-controller recovery is forward-only')
    parser.add_argument('--bundle', type=Path, help='Previously reviewed bundle; otherwise package canonical source')
    args = parser.parse_args()
    if args.rollback:
        parser.error('Occupied controller rollback is not authorized by the canonical forward transition. Review the retained root-only journals using the coordinated recovery path; no mutation dispatched.')
    if args.platform_redirect:
        need(not args.admission and args.web_prepared is None and args.infra_prepared is None and
             args.revision==REDIRECT_BASELINE and args.bundle is None,'HOSTING_PLATFORM_REDIRECT_SCOPE')
    elif args.gateway_v155 or args.gateway_v156:
        need(not args.admission and args.web_prepared is None and args.infra_prepared is None and
             args.revision==LIVE_REVISION and args.bundle is None,'HOSTING_MANUAL_SCOPE')
    else:
        need(all(isinstance(v, str) and HEX.fullmatch(v) for v in (args.web_prepared, args.infra_prepared)), 'HOSTING_FAST_PREPARED_PINS_REQUIRED')
    need((args.deploy and isinstance(args.plan_sha, str) and HEX.fullmatch(args.plan_sha)) or
         (not args.deploy and args.plan_sha is None), 'HOSTING_FAST_PLAN_APPROVAL_REQUIRED')
    need(not args.deploy or args.accept_forward_recovery, 'HOSTING_FAST_FORWARD_RECOVERY_ACK_REQUIRED')
    reviewed = {} if args.platform_redirect or args.gateway_v155 or args.gateway_v156 else admissions(args.admission)
    root = Path(git(args.repo.resolve(), 'rev-parse', '--show-toplevel'))
    d = root / DEPLOYMENT
    sys.path.insert(0, str(d))
    import deploy as engine
    import application_update as app
    import release_build as release
    need(git(root, 'branch', '--show-current') == 'main', 'MAIN_BRANCH_REQUIRED')
    revision = git(root, 'rev-parse', '--verify', '--end-of-options', args.revision + '^{commit}')
    ancestor(root, revision, 'HEAD')
    if args.deploy:
        commands = release.Commands(root)
        release.check_origin(commands)
        need(not git(root,'status','--porcelain') and
             git(root,'rev-parse','HEAD')==release.remote_head(commands,'main'),
             'CLEAN_VERIFIED_MAIN_REQUIRED')
    common = Path(git(root, 'rev-parse', '--git-common-dir'))
    if not common.is_absolute():common = root / common
    state = common / 'zoebuild-release-build'
    if args.gateway_v155 or args.gateway_v156:
        state.mkdir(mode=0o700,exist_ok=True)
    need(state.is_dir() and not state.is_symlink(), 'BUILD_RECEIPT_DIRECTORY_MISSING')
    m = engine.manifest(d / 'release-v1.json')
    with (state / 'automation.lock').open('a') as lock, tempfile.TemporaryDirectory(prefix='zb-fast-hosting-') as tmp:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if args.platform_redirect:
            images = build_receipt(state,revision,release,platform=True)
            need('runner_image' in images,'HOSTING_PLATFORM_RUNNER_RECEIPT_REQUIRED')
            ref = images['app_image']
        else:
            ref = LIVE_APP if args.gateway_v155 or args.gateway_v156 else build_receipt(state, revision, release)
        request = {'revision': revision, 'image': ref, 'web_prepared': args.web_prepared,
                   'infra_prepared': args.infra_prepared, 'admissions': reviewed}
        if args.gateway_v156:request['gateway']='v156'
        if args.platform_redirect:request.update(gateway='platform-redirect',runner=images['runner_image'])
        folder = Path(tmp)
        bundle = args.bundle.resolve() if args.bundle else folder / 'hosting.tar.gz'
        if not args.bundle:
            subprocess.run([sys.executable, '-B', str(d.parent / 'package-hosting.py'), '--output', str(bundle),
                            *(['--occupied-platform-redirect','--self-test'] if args.platform_redirect else [])],
                           cwd=root, check=True, stdin=subprocess.DEVNULL)
        archive = folder / 'package.zip'
        package_sha, names = package(root, bundle, archive, app.PREPARE_MODULES)
        if sys.stdin.isatty():
            engine.operator_auth(m, 'begin')
        else:
            for role in ('web','infra'):
                engine.ssh(m,role,engine.operator_auth_command(m,role,'-n -v'),tty=False)
        paths = {}
        processes = {}
        mode = 'deploy' if args.deploy else 'plan'
        try:
            for role in ('web', 'infra'):
                remote = engine.ssh(m, role, 'umask 077; mktemp -d /tmp/zb-fast-hosting.XXXXXXXX', tty=False)
                need(re.fullmatch(r'/tmp/zb-fast-hosting\.[A-Za-z0-9]{8}', remote), 'HOSTING_FAST_UPLOAD_SCOPE')
                paths[role] = remote
                subprocess.run(['scp', *engine.SSH_OPTIONS, str(archive),
                    'deploy@' + m['HOSTS'][role][0] + ':' + remote + '/package.zip'],
                    check=True, stdin=subprocess.DEVNULL, timeout=300)
            for role in ('web', 'infra'):
                cmd = 'sudo -n /usr/bin/python3 -I -B -c ' + shlex.quote(BOOTSTRAP) + ' ' + shlex.join([
                    paths[role] + '/package.zip', package_sha, json.dumps(names), role, mode,
                    canonical(request).decode(), args.plan_sha or ''])
                processes[role] = subprocess.Popen(['ssh', *engine.SSH_OPTIONS, '-o', 'BatchMode=yes', '-T',
                    'deploy@' + m['HOSTS'][role][0], cmd], stdin=subprocess.PIPE, stdout=subprocess.PIPE)
            relay(processes['web'], processes['infra'], mode)
            print('HOSTING_FAST_PLAN_ONLY=PASS PRODUCTION_MUTATION=NO' if mode == 'plan' else
                  'HOSTING_FAST_UPGRADE=PASS CUSTOMER_RUNTIME_REPLACED=NO APP_IMAGE_CHANGED=NO', flush=True)
        finally:
            for proc in processes.values():
                if proc.poll() is None:
                    with contextlib.suppress(Exception):proc.stdin.close()
                    with contextlib.suppress(subprocess.TimeoutExpired):proc.wait(timeout=10)
            for role, path in paths.items():
                if role in processes and processes[role].poll() is None:
                    continue  # remote program may still need its input; preserve
                with contextlib.suppress(Exception):
                    engine.ssh(m, role, 'rm -f -- ' + shlex.quote(path + '/package.zip') + '; rmdir -- ' + shlex.quote(path), tty=False)


if __name__ == '__main__':
    try:
        main()
    except (RuntimeError, OSError, ValueError, KeyError, subprocess.SubprocessError) as exc:
        # Avoid printing command argv (which may contain entire source) or
        # inspect output. A canonical reason code is safe and actionable.
        print('HOSTING_FAST_UPGRADE=BLOCKED_OR_INCOMPLETE ' + safe_reason(exc), file=sys.stderr, flush=True)
        sys.exit(1)
