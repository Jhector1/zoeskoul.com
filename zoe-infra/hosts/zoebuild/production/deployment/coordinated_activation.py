"""One locked, operator-approved Accounts and Payment transition on the Web host."""

import argparse
import json
import os
from pathlib import Path
import re
import shutil
import socket
import sys
import time
import zipfile

import checks
import coordinated_database as db
import coordinated_evidence as evidence
import coordinated_fence as fence
import coordinated_host_review as review
import coordinated_services as services
from coordinated_contracts import CANDIDATE_EXPECTED
from coordinated_journal import Journal, digest, exclusive, private, local_image_retirement
import deploy
from deploy import require as need

INPUT = deploy.BASE / 'v20e21-inputs'
STATE = deploy.BASE / 'accounts-payment-v20e21'
STOPS = tuple('stop-' + n for n in services.OLD)
STARTS = tuple('start-' + n for n in services.ORDER)
CONNECT = tuple('attach-' + n for n in (*services.EDGE_NETS, 'web'))
TRANSITIONS = tuple(owner + '-' + domain for domain, g, owner in db.TRANSITIONS)
PHASES = (
    'fence',
    'hold-timer',
    'hold-weekly',
    'drain',
    *STOPS,
    'snapshot',
    'offhost',
    'migrate',
    'roles',
    *TRANSITIONS[:2],
    'assign',
    *TRANSITIONS[2:],
    'network',
    'edge-compose',
    *CONNECT,
    *STARTS,
    'postflight',
    'accept',
    'open',
    'restore-weekly',
    'restore-timer',
    'smoke',
    'retention',
)
ABORT = (*('restart-' + n for n in reversed(services.OLD)), 'restore-weekly', 'restore-timer', 'abort', 'unfence')

QUIET = """
SELECT json_build_array(
 (SELECT count(*) FROM public."StripeEvent" WHERE status NOT IN ('processed','ignored')),
 (SELECT count(*) FROM public."BuildRun" WHERE status IN ('running','queued')),
 (SELECT count(*) FROM public."BuildDeployment" WHERE status IN ('queued','building','deploying')),
 (SELECT count(*) FROM public."BuildMediaGenerationJob" WHERE state IN ('dispatching','pending')),
 (SELECT count(*) FROM public."BuildHostedPublicationOperation" o WHERE o."completedAt" IS NULL
  AND to_jsonb(o)->>'supersededBy' IS NULL),
 (SELECT count(*) FROM public."PlatformProductCheckoutReservation" WHERE livemode),
 (SELECT count(*) FROM public."User" WHERE "billingCheckoutAttemptId" IS NOT NULL))
"""
PENDING = """
SELECT json_build_array(
 (SELECT count(*) FROM public."PaymentCredential" WHERE "leaseId" IS NOT NULL),
 (SELECT count(*) FROM public."PaymentOutbox" WHERE "acknowledgedAt" IS NULL),
 (SELECT count(*) FROM public."PaymentReceipt" WHERE status IN ('queued','dead','processing')),
 (SELECT count(*) FROM public."MerchantPayment" WHERE state IN ('review','disputed')),
 (SELECT count(*) FROM public."MerchantRefund" WHERE status IN ('REVIEW','PENDING')))
"""
LIVE_INCIDENTS = """
SELECT json_build_array(
 (SELECT count(*) FROM public."StripeEvent" WHERE status NOT IN ('processing','processed','ignored')),
 (SELECT count(*) FROM public."PaymentReceipt" WHERE status='dead'),
 (SELECT count(*) FROM public."MerchantPayment" WHERE state IN ('review','disputed')),
 (SELECT count(*) FROM public."MerchantRefund" WHERE status='REVIEW'))
"""
SESSIONS = """
SELECT json_build_object('prepared',(SELECT count(*) FROM pg_prepared_xacts WHERE database=current_database()),
 'clients',coalesce(json_agg(json_build_array(usename,host(client_addr),state)),'[]'))
 FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid() AND backend_type='client backend'
"""


def sessions(live, drained=False):
    allowed = set()
    for n in (*services.CLIENTS, services.PAYMENT, services.ACCOUNTS):
        if n in live and live[n]['State']['Running']:
            role = (
                'zoebuild_hosted_renewal'
                if n == services.RENEWAL
                else db.RUNTIME if n == services.PAYMENT else db.APP
            )
            allowed.add((role, live[n]['NetworkSettings']['Networks'][services.DB]['IPAddress']))
    data = db.query(SESSIONS)
    need(
        data['prepared'] == 0
        and all(
            (role, ip) in allowed and (not drained or role == 'zoebuild_hosted_renewal' or state == 'idle')
            for role, ip, state in data['clients']
        ),
        'UNEXPECTED_SESSION_OR_PREPARED_TRANSACTION',
    )


def untouched(live):
    return digest(
        {
            n: [
                r['Id'],
                r['Image'],
                r['State']['Status'],
                r['State']['StartedAt'],
                r['RestartCount'],
                sorted(r['NetworkSettings']['Networks']) if n != services.EDGE else [],
            ]
            for n, r in live.items()
            if n not in services.ORDER or n in services.ADOPTED
        }
    )


def stage(doc):
    return [r['phase'] for r in doc['done']]


def expected_db(done):
    return (2 if 'migrate' in done else 0, 'roles' in done, len(set(done) & set(TRANSITIONS)))


def match(before, after, value):
    if value == after:
        return 'after'
    need(value == before, 'AMBIGUOUS_HOST_STATE')
    return 'before'


def validate_prefix(done, pending, status):
    allowed = [expected_db(done)]
    if pending in ('migrate', 'roles', *TRANSITIONS):
        allowed.append(expected_db(done + [pending]))
        if pending == 'migrate':
            allowed.append((1, False, 0))
    need(status in allowed, 'DATABASE_JOURNAL_CONFLICT')


class Host:
    def __init__(self, bundle, config, root=INPUT, directory=STATE):
        self.root, self.directory = root, directory
        self.cfg, self.bundle = config, bundle
        for k in ('files', 'dependencies'):
            for path, pin in config[k].items():
                evidence.checked(Path(path), pin, k == 'files')
        self.jobs = fence.Jobs(config)
        self.edge = fence.Edge(config)
        self.docs, self.history = evidence.historical(config, bundle)
        self.inputs = self.files()
        urls = {}
        for role in (db.RUNTIME, db.OPERATOR, db.authority.LOGIN_ROLE):
            path = root / (role + '.url')
            need(str(path) in config['files'], 'MISSING_LOGIN_FILE')
            urls[role] = db.credential(evidence.protected_bytes(path, 16384), role)
        need(len({db.unquote(db.urlsplit(u).password) for u in urls.values()}) == 3, 'REUSED_PASSWORD')
        self.services = services.Services(config, CANDIDATE_EXPECTED['images'], urls, directory)
        pg = checks.inspect(checks.D, 'container', review.PG)
        need(not any((pg['NetworkSettings']['Ports'] or {}).values()), 'PUBLISHED_POSTGRES')
        self.database = db.Database(
            CANDIDATE_EXPECTED['images']['app_image'],
            urls,
            bundle['scripts'],
            bundle['inventory'],
            pg['NetworkSettings']['Networks'][services.DB]['IPAddress'],
        )
        self.completed = {}
        self.refreshes = {}
        self.aborting = False

    def files(self):
        cfg = self.cfg
        need(
            cfg['dependencies'] and cfg['files'] and isinstance(cfg['protected_images'], list),
            'INPUT_REVIEW_REQUIRED',
        )
        for key in ('files', 'dependencies'):
            for name, pin in cfg[key].items():
                evidence.checked(Path(name), pin, key == 'files')
        for p, pin in self.history.items():
            evidence.checked(Path(p), pin)
        return digest(
            [
                cfg,
                self.history,
                self.bundle['bundle_sha256'],
                deploy.sha(evidence.protected_bytes(self.root / 'inputs.json')),
            ]
        )

    def plan(self):
        need(not os.path.lexists(self.directory / 'journal.json'), 'EXISTING_ACTIVATION')
        need(not os.path.lexists(self.directory / 'backup'), 'UNBOUND_BACKUP')
        live = services.rows()
        nets = review.networks()
        services.baseline(self.docs, live, nets, self.services, self.edge)
        baseline = self.services.preflight(live)
        net_ids = services.networks(live, nets)
        jobs = self.jobs.state()
        need(jobs['weekly'] and self.jobs.idle(), 'ACTIVE_JOB_OR_HELD_CRON')
        sessions(live)
        need(self.database.status() == (0, False, 0), 'DATABASE_NOT_PRISTINE')
        self.database.verify_source()
        need(shutil.which('age') and re.fullmatch(r'age1[a-z0-9]{58}', self.cfg['recipient']), 'AGE_REQUIRED')
        ram = int(re.search(r'MemAvailable:\s+(\d+)', Path('/proc/meminfo').read_text())[1]) * 1024
        size = db.query("SELECT pg_database_size(current_database())")
        need(
            shutil.disk_usage(deploy.BASE).free > max(5 * 2**30, 3 * size) and ram > max(2 * 2**30, 4 * size),
            'INSUFFICIENT_CAPACITY',
        )
        services.stripe_endpoint(services.WEB, self.cfg['stripe'], evidence.WEBHOOK)
        gate = evidence.gate(self.root, 'review', self.inputs, self.cfg['stripe'])
        originals = {
            n: dict(
                id=live[n]['Id'],
                policy=live[n]['HostConfig']['RestartPolicy'],
                image=live[n]['Image'],
                started=live[n]['State']['StartedAt'],
            )
            for n in services.OLD
        }
        need(
            all(r['policy']['Name'] in ('always', 'unless-stopped', 'no') for r in originals.values()),
            'UNSUPPORTED_RESTART_POLICY',
        )
        need(
            not set(services.EDGE_NETS) & live[services.EDGE]['NetworkSettings']['Networks'].keys(),
            'EDGE_ALREADY_ATTACHED',
        )
        need(not self.services.edge_installed(), 'EXISTING_EDGE_OVERRIDE')
        need(self.files() == self.inputs, 'INPUT_CHANGED')
        return dict(
            schema=1,
            revision=evidence.REVISION,
            inputs=self.inputs,
            review=gate,
            system=db.SYSTEM,
            database='zoeskoul',
            environment='live',
            ledger=db.LEDGER,
            jobs=jobs,
            networks=net_ids,
            untouched=untouched(live),
            originals=originals,
            edge=self.edge.pins,
            refs=self.services.refs,
            protected=self.cfg['protected_images'],
            phases=list(PHASES),
            **baseline
        )

    def attach(self, doc):
        self.doc = doc
        self.plan_data = doc['plan']
        self.pin = doc['plan_hash']
        need(
            self.plan_data['inputs'] == self.inputs and self.plan_data['edge'] == self.edge.pins,
            'RECOVERY_INPUT_DRIFT',
        )
        self.proofs = {r['phase']: r['proof'] for r in doc['done']}
        for item in doc.get('recoveries', []):
            self.proofs.update(item.get('renewed', {}))

    def gate(self, name, binding=None):
        print('REVIEW_REQUIRED=' + name + ' BINDING=' + (binding or self.pin), flush=True)
        need(input('Install fresh protected evidence, then type REVIEWED > ') == 'REVIEWED', 'REVIEW_REQUIRED')
        return evidence.gate(
            self.root,
            name,
            binding or self.pin,
            self.cfg['stripe'],
            int(deploy.datetime.datetime.fromisoformat(self.doc['started']).timestamp()),
        )

    def generations(self):
        actual = db.query(db.AUTHORITY)
        need(db.authority_index(actual) == 4, 'DOMAINS_INCOMPLETE')
        return {d: g for d, g, owner, env in actual['rows']}

    def guard(self, doc):
        self.attach(doc)
        p = self.plan_data
        done = stage(doc)
        current = (doc['pending'] or {}).get('phase')
        need(self.files() == p['inputs'], 'INPUT_DRIFT')
        for n, pin in p['rollback'].items():
            image = checks.inspect(checks.D, 'image', pin)
            need(pin in image['RepoDigests'] and image['Id'] == p['originals'][n]['image'], 'ROLLBACK_DRIFT')
        live = services.rows()
        need(untouched(live) == p['untouched'], 'UNRELATED_CONTAINER_DRIFT')
        nets = review.networks()
        need(services.networks(live, nets) == p['networks'], 'NETWORK_IDENTITY_CHANGED')
        required = [n for n in services.CLIENTS if n in live or current != 'start-' + n]
        services.inventory_check(
            live, [*required, *[n for n in (services.PAYMENT, services.ACCOUNTS) if n in live]]
        )
        # Normal admitted work is permitted only after the approved ingress
        # opening actually took effect. A pending, not-yet-loaded opening
        # must retain the full pre-cutover drain invariant.
        opened = (not self.aborting and ('open' in done or current == 'open')
                  and self.edge.state() == ('open', 'open'))
        status = self.database.status(require_drained=not opened)
        if self.aborting:
            need(status == (0, False, 0), 'ABORT_AFTER_MUTATION')
            need(all(live[n]['Id'] == p['originals'][n]['id'] for n in services.OLD), 'ABORT_ORIGINAL_REQUIRED')
            need(
                self.edge.state()
                in (
                    ('original', 'original'),
                    ('fenced', 'fenced'),
                    ('fenced', 'original'),
                    ('original', 'fenced'),
                ),
                'ABORT_EDGE_SCOPE',
            )
            return
        validate_prefix(done, current, status)
        mode = 'open' if 'open' in done else 'fenced' if 'fence' in done else 'original'
        if current not in ('fence', 'open'):
            need(self.edge.state() == (mode, mode), 'INGRESS_DRIFT')
        if mode == 'fenced' and current != 'open':
            self.edge.probe('fenced')
        actual = self.jobs.state()
        need(actual['cron'] == p['jobs']['cron'] and actual['units'] == p['jobs']['units'], 'JOB_DRIFT')
        for job in ('weekly', 'timer'):
            hold = 'hold-' + job in done and 'restore-' + job not in done
            keys = [job, 'enabled'] if job == 'timer' else [job]
            if current not in ('hold-' + job, 'restore-' + job):
                need(
                    all(actual[k] == self.jobs.desired(p['jobs'], job, hold)[k] for k in keys), 'SCHEDULER_DRIFT'
                )
        if 'drain' in done and 'restore-weekly' not in done and 'open' not in done:
            need(self.jobs.idle(), 'ACTIVE_JOB')
        sessions(live, 'drain' in done and mode == 'fenced' and current != 'open')
        for n in services.ORDER:
            if n in services.ADOPTED:
                need(n in live and live[n]['Id'] == p['adopted'][n] and live[n]['Image'] == p['images'][n]
                     and services.healthy(live[n]), 'ADOPTED_AUXILIARY_DRIFT')
                self.services.verify(n, live[n], p, {d: g for d, g, _ in db.TRANSITIONS})
            if current in ('start-' + n, 'stop-' + n):
                continue
            if 'start-' + n in done:
                need(
                    live[n]['Image'] == p['images'][n]
                    and services.healthy(live[n])
                    and digest(live[n]['Id']) == self.proofs['start-' + n],
                    'CANDIDATE_SERVICE_DRIFT',
                )
            elif n in services.ADOPTED:
                continue
            elif n in services.OLD:
                row = live[n]
                need(
                    row['Id'] == p['originals'][n]['id']
                    and (self.stopped(row) if 'stop-' + n in done else services.healthy(row)),
                    'OLD_WRITER_DRIFT',
                )
            else:
                need(n not in live, 'UNEXPECTED_CANDIDATE')
        if 'network' in done:
            need(digest(self.network(nets)) == self.proofs['network'], 'PRIVATE_NETWORK_DRIFT')
        if current != 'edge-compose':
            need(self.services.edge_installed() is ('edge-compose' in done), 'EDGE_COMPOSE_DRIFT')
        for phase in CONNECT:
            if phase in done:
                need(self.connected(phase, live), 'EDGE_ATTACHMENT_DRIFT')
        if 'snapshot' in done and mode == 'fenced' and current != 'open':
            self.backup_proof()
            need(self.database.fingerprint() == self.financial(), 'FINANCIAL_DRIFT')
            self.quiet(status[0])
        if 'roles' in done and mode == 'fenced' and current != 'open':
            self.database.audit()
        if 'offhost' in done:
            need(digest(self.backup_proof()) == self.proofs['offhost'], 'OFFHOST_PROOF_DRIFT')

    def quiet(self, count):
        need(db.query(QUIET) == [0] * 7 and (count == 0 or db.query(PENDING) == [0] * 5), 'WORK_NOT_DRAINED')

    def financial(self):
        return next(r['before']['financial'] for r in self.doc['done'] if r['phase'] == 'snapshot')

    def backup_proof(self):
        folder = self.directory / 'backup'
        private(folder, True)
        proof = evidence.read(folder / 'proof.json')
        need(proof['plan'] == self.pin and proof['financial'] == self.financial(), 'BACKUP_BINDING')
        evidence.checked(folder / 'snapshot.age', proof['cipher'])
        return proof

    def network(self, nets):
        name = self.services.webnet
        net = nets[name]
        need(
            net['internal'] is True
            and net['driver'] == 'bridge'
            and set(net['members']) <= {services.EDGE, services.WEB},
            'WEB_NETWORK_SCOPE',
        )
        return net['id']

    def connected(self, phase, live):
        net = self.netname(phase)
        edges = live[services.EDGE]['NetworkSettings']['Networks']
        if net not in edges:
            return False
        need(net != services.ALIAS or 'zoeskoul.com' in edges[net]['Aliases'], 'EDGE_ALIAS_DRIFT')
        return True

    def netname(self, phase):
        return self.services.webnet if phase == 'attach-web' else phase.removeprefix('attach-')

    @staticmethod
    def stopped(row):
        return (
            row['State']['Status'] == 'exited'
            and not row['State']['OOMKilled']
            and row['State']['ExitCode'] in (0, 143)
            and row['HostConfig']['RestartPolicy']['Name'] == 'no'
        )

    def before(self, phase):
        print('INTENT=' + phase, flush=True)
        if phase == 'snapshot':
            self.quiet(0)
            return dict(financial=self.database.fingerprint())
        if phase in TRANSITIONS:
            d, g, o = db.TRANSITIONS[TRANSITIONS.index(phase)]
            return dict(
                domain=d,
                expected=g - 1,
                target=g,
                owner=o,
                system=db.SYSTEM,
                database='zoeskoul',
                environment='live',
            )
        if phase in STARTS:
            return dict(generations=self.generations())
        if phase == 'network':
            need(self.services.webnet not in review.networks(), 'UNEXPECTED_WEB_NETWORK')
        if phase == 'migrate':
            self.database.verify_source()
        return {'state': len(self.doc['done'])}

    def reconcile(self, intent):
        # A separate recovery approval references both the exact journal and
        # next phase. Refuse overlap even if the initiating CLI has died.
        need(
            not review.docker('ps', '-aq', '--filter', 'name=^/zoeskoul-v20e21-migration$'),
            'MIGRATION_COMMAND_STILL_PRESENT',
        )
        if intent['phase'] == 'open' and self.edge.state() == ('open', 'fenced'):
            # A lost reload left the old fence active. Restore its on-disk
            # bytes first, then repeat every admission check under the lock.
            self.edge.change('open', 'fenced', unloaded=True)

    def observe(self, intent):
        phase = intent['phase']
        if phase in self.completed:
            return 'after'
        if phase in ('fence', 'open', 'unfence'):
            old, new = self.edge_pair(phase)
            disk, loaded = self.edge.state()
            if phase == 'unfence' and (disk, loaded) == ('fenced', 'original'):
                return 'before'
            need((disk, loaded) in ((old, old), (new, old), (new, new)), 'EDGE_UNCERTAIN')
            return 'after' if loaded == new else 'before'
        if phase.startswith(('hold-', 'restore-')):
            job = phase.split('-')[1]
            goal = self.jobs.desired(self.plan_data['jobs'], job, phase.startswith('hold-'))
            actual = self.jobs.state()
            return (
                'after'
                if actual[job] == goal[job] and (job != 'timer' or actual['enabled'] == goal['enabled'])
                else 'before'
            )
        if phase.startswith(('stop-', 'restart-', 'start-')):
            verb, n = phase.split('-', 1)
            row = services.rows().get(n)
            if verb == 'start' and n in services.ADOPTED:
                need(row and row['Id'] == self.plan_data['adopted'][n] and services.healthy(row)
                     and row['Image'] == self.plan_data['images'][n], 'ADOPTED_AUXILIARY_DRIFT')
                return 'after'
            if verb == 'start' and row and row['Image'] == self.plan_data['images'][n]:
                return 'after' if row['State']['Running'] else 'before'
            if verb == 'start' and (n in services.NEW or row is None):
                need(row is None, 'UNKNOWN_NEW_CONTAINER')
                return 'before'
            need(row and row['Id'] == self.plan_data['originals'][n]['id'], 'OLD_IDENTITY')
            if verb == 'restart':
                return (
                    'after'
                    if row['State']['Running']
                    and row['HostConfig']['RestartPolicy'] == self.plan_data['originals'][n]['policy']
                    else 'before'
                )
            if self.stopped(row):
                return 'after' if verb == 'stop' else 'before'
            need(verb == 'stop' and row['State']['Running'], 'OLD_STOP_UNCERTAIN')
            return 'before'
        if phase == 'snapshot':
            return 'after' if (self.directory / 'backup').exists() else 'before'
        if phase in ('migrate', 'roles', *TRANSITIONS):
            done = stage(self.doc)
            actual = self.database.status()
            if phase == 'migrate' and actual == (1, False, 0):
                # Only a clean, confirmed first Prisma commit may continue.
                return 'before'
            return match(expected_db(done), expected_db(done + [phase]), actual)
        if phase == 'edge-compose':
            return 'after' if self.services.edge_installed() else 'before'
        if phase == 'network':
            return 'after' if self.services.webnet in review.networks() else 'before'
        if phase in CONNECT:
            return 'after' if self.connected(phase, services.rows()) else 'before'
        return 'before'

    def edge_pair(self, phase):
        return {'fence': ('original', 'fenced'), 'open': ('fenced', 'open'), 'unfence': ('fenced', 'original')}[
            phase
        ]

    def postflight(self):
        live = services.rows()
        gens = self.generations()
        self.database.audit()
        for n in services.ORDER:
            self.services.verify(n, live[n], self.plan_data, gens)
        services.probes(self.cfg['relay_ip'])
        self.quiet(2)
        need(self.database.fingerprint() == self.financial(), 'FINAL_FINANCIAL_DRIFT')
        self.generations()
        self.edge.probe('fenced')

    def acceptance(self):
        self.postflight()
        services.stripe_endpoint(services.PAYMENT, self.cfg['stripe'], evidence.TARGET)
        need(
            digest(evidence.gate(self.root, 'accept', self.pin, self.cfg['stripe'])) == self.proofs['accept'],
            'ACCEPTANCE_DRIFT',
        )

    def apply(self, intent):
        phase = intent['phase']
        if phase in ('fence', 'open', 'unfence'):
            if phase == 'open':
                self.acceptance()
                self.guard(self.doc)
            if phase == 'unfence':
                need(self.jobs.state() == self.plan_data['jobs'], 'SCHEDULE_NOT_RESTORED')
                services.stripe_endpoint(services.WEB, self.cfg['stripe'], evidence.WEBHOOK)
                if self.edge.state() == ('fenced', 'original'):
                    self.edge.change('fenced', 'original', unloaded=True)
                    return
            self.edge.change(*self.edge_pair(phase))
        elif phase.startswith(('hold-', 'restore-')):
            self.jobs.set(phase.split('-')[1], self.plan_data['jobs'], phase.startswith('hold-'))
        elif phase == 'drain':
            self.jobs.wait()
            end = time.monotonic() + 300
            while db.query(QUIET) != [0] * 7:
                need(time.monotonic() < end, 'DRAIN_TIMEOUT')
                time.sleep(3)
            self.completed[phase] = self.gate(phase)
            self.quiet(0)
            services.stripe_endpoint(services.WEB, self.cfg['stripe'], evidence.WEBHOOK)
        elif phase.startswith(('stop-', 'restart-')):
            verb, n = phase.split('-', 1)
            old = self.plan_data['originals'][n]
            if verb == 'stop':
                self.quiet(0)
                db.command(checks.D + ['update', '--restart=no', old['id']])
                db.command(checks.D + ['stop', '--signal', 'SIGTERM', '--timeout', '-1', old['id']], timeout=900)
            else:
                db.command(checks.D + ['update', '--restart=' + old['policy']['Name'], old['id']])
                if not services.rows()[n]['State']['Running']:
                    db.command(checks.D + ['start', old['id']])
        elif phase == 'snapshot':
            evidence.backup(self.directory, self.pin, self.cfg['recipient'], intent['before']['financial'])
        elif phase == 'offhost':
            proof = self.backup_proof()
            print('ENCRYPTED_SHA256=' + proof['cipher'], flush=True)
            need(input('Off-host verification digest > ') == proof['confirmation'], 'OFFHOST_NOT_VERIFIED')
            self.completed[phase] = proof
        elif phase == 'migrate':
            self.guard(self.doc)
            self.database.migrate()
        elif phase == 'roles':
            self.database.provision()
        elif phase in TRANSITIONS:
            if phase.startswith('payment-'):
                need(
                    digest(evidence.gate(self.root, 'assign', self.pin, self.cfg['stripe']))
                    == self.proofs['assign'],
                    'ASSIGNMENT_REVIEW_DRIFT',
                )
            self.database.transition(TRANSITIONS.index(phase))
        elif phase == 'network':
            db.command(checks.D + ['network', 'create', '--driver', 'bridge', '--internal', self.services.webnet])
        elif phase == 'edge-compose':
            self.services.install_edge()
        elif phase in CONNECT:
            net = self.netname(phase)
            alias = ['--alias', 'zoeskoul.com'] if net == services.ALIAS else []
            db.command(checks.D + ['network', 'connect', *alias, net, services.EDGE])
        elif phase in STARTS:
            n = phase.removeprefix('start-')
            gens = self.generations()
            need(
                gens == intent['before']['generations']
                and digest(list(self.services.render(n, gens))) == self.plan_data['rendered'][n],
                'RENDER_DRIFT',
            )
            self.services.start(n, gens)
        elif phase == 'postflight':
            self.postflight()
            self.completed[phase] = self.financial()
        elif phase in ('assign', 'accept', 'smoke', 'abort'):
            if phase == 'smoke':
                self.edge.probe('open')
                services.stripe_endpoint(services.PAYMENT, self.cfg['stripe'], evidence.TARGET)
                services.probes(self.cfg['relay_ip'])
                need(self.jobs.state() == self.plan_data['jobs'], 'JOB_RESTORE')
            self.completed[phase] = self.gate(phase)
            if phase == 'smoke':
                self.database.audit()
                # Live traffic may have queued legitimate work or active
                # admissions. Keep authority, ACL, consistency and provider
                # reconciliation gates, not the pre-opening zero-work gate.
                need(self.database.status(require_drained=False) == (2, True, 4), 'LIVE_AUTHORITY_DRIFT')
                need(db.query(LIVE_INCIDENTS) == [0] * 4, 'LIVE_FINANCIAL_INCIDENT')
        elif phase == 'retention':
            need(
                self.jobs.state() == self.plan_data['jobs']
                and digest(evidence.gate(self.root, 'smoke', self.pin, self.cfg['stripe']))
                == self.proofs['smoke'],
                'SMOKE_APPROVAL_DRIFT',
            )
            self.edge.probe('open')
            services.stripe_endpoint(services.PAYMENT, self.cfg['stripe'], evidence.TARGET)
            services.cleanup(self.plan_data, lambda: self.guard(self.doc))
            self.completed[phase] = self.plan_data['rollback']
        else:
            raise RuntimeError('UNKNOWN_PHASE')

    def verify(self, intent):
        phase = intent['phase']
        if phase in self.completed:
            return self.completed[phase]
        if phase in ('fence', 'open', 'unfence'):
            self.edge.probe(self.edge_pair(phase)[1])
            return self.edge.state()
        if phase.startswith(('hold-', 'restore-')):
            return self.jobs.state()
        if phase in STARTS:
            n = phase.removeprefix('start-')
            return self.services.verify(n, services.rows()[n], self.plan_data, self.generations())
        if phase.startswith(('stop-', 'restart-')):
            n = phase.split('-', 1)[1]
            if phase.startswith('restart-'):
                end = time.monotonic() + 300
                while not services.healthy(services.rows()[n]):
                    need(time.monotonic() < end, 'RESTART_UNHEALTHY')
                    time.sleep(3)
            return self.plan_data['originals'][n]['id']
        if phase == 'snapshot':
            proof = evidence.read(self.directory / 'backup' / 'proof.json')
            need(
                proof['financial'] == intent['before']['financial'] == self.database.fingerprint()
                and proof['plan'] == self.pin,
                'BACKUP_DRIFT',
            )
            return proof['hashes']
        if phase == 'edge-compose':
            return self.services.edge_installed()
        if phase == 'network':
            return self.network(review.networks())
        if phase in CONNECT:
            return self.netname(phase)
        if phase == 'roles':
            self.database.audit()
        if phase in TRANSITIONS:
            return db.query(db.AUTHORITY)
        need(phase in ('migrate', 'roles'), 'UNKNOWN_VERIFICATION')
        return self.database.status()


def recovery(journal, host, args, directory):
    abort = Journal(directory, ABORT, 'abort.json')
    target = abort if abort.doc else journal
    status = target.status()
    need(
        status['state'] == 'forward-recovery'
        and args.approve == status['plan_hash']
        and args.at == status['next']
        and args.journal == status['journal_hash'],
        'RECOVERY_SCOPE',
    )
    need(not abort.doc or args.abort, 'ABORT_IN_PROGRESS')
    host.attach(target.doc)
    review_pin = host.gate('recover', args.journal)
    if args.abort:
        need(
            PHASES.index(journal.status()['next']) < PHASES.index('migrate')
            and host.database.status() == (0, False, 0),
            'FORWARD_ONLY',
        )
        need(
            evidence.read(host.root / 'recover.json')['checks']['no_uncertain_effect'] is True, 'ABORT_UNCERTAIN'
        )
        host.aborting = True
        if not abort.doc:
            abort.begin(journal.doc['plan'], args.approve)
        target = abort
    renewed = {}
    if not args.abort:
        if args.at in ('payment-platform', 'payment-merchant'):
            renewed['assign'] = digest(host.gate('assign'))
        if args.at == 'open' and host.edge.state() != ('open', 'open'):
            renewed['accept'] = digest(host.gate('accept'))
        if args.at == 'retention':
            renewed['smoke'] = digest(host.gate('smoke'))
    target.doc.setdefault('recoveries', []).append(
        dict(at=args.at, prior=args.journal, evidence=review_pin, renewed=renewed, time=deploy.now())
    )
    target.save()
    return target.run(args.approve, host)


def skeleton(kind):
    """Non-authorizing worksheet. Never derive confirmations or secret values."""
    if kind != 'inputs':
        return dict(
            stage=kind,
            binding=None,
            timestamp=None,
            revision=evidence.REVISION,
            checks=dict.fromkeys(evidence.CHECKS[kind]),
            artifacts={},
            uncertain=None,
            outcomes=None,
            stripe=dict(
                id=None,
                url=None,
                events=None,
                live=None,
                enabled=None,
                in_place_approved=None,
                secret_continuity=None,
                single_delivery_route=None,
                retry_enabled=None,
                delivery_reviewed=None,
                masyglink_unchanged=None,
                unresolved=None,
                retry_ids=None,
            ),
        )
    from coordinated_contracts import RECEIPT_PATHS

    cutover = evidence.read(Path(RECEIPT_PATHS['V20E14R3']))
    evidence.validate('V20E14R3', cutover)
    specs = {}
    dependencies = {fence.MONITOR: None, fence.WEEKLY: None}
    for n in (*services.ORDER, services.EDGE):
        spec = dict(project=None, working_directory=None, compose_files=[], env_file=None, service=None)
        if n in cutover['services'] or n in services.ADOPTED:
            row = checks.inspect(checks.D, 'container', n)
            labels = row['Config']['Labels']
            spec.update(
                project=labels['com.docker.compose.project'],
                working_directory=labels['com.docker.compose.project.working_dir'],
                compose_files=labels['com.docker.compose.project.config_files'].split(','),
                service=labels['com.docker.compose.service'],
            )
            if n in cutover['services']:
                dependencies.update(cutover['services'][n]['compose_file_sha256'])
            else:
                dependencies.update({p: None for p in spec['compose_files']})
        specs[n] = spec
    files = {str(INPUT / (r + '.url')): None for r in (db.RUNTIME, db.OPERATOR, db.authority.LOGIN_ROLE)}
    ca = str(Path(cutover['source_render']) / 'combined-ca.pem')
    files[ca] = None
    return dict(
        services=specs,
        web_network=cutover['new_network']['name'],
        files=files,
        dependencies=dependencies,
        timer=None,
        hold=dict(timer=None, weekly=None),
        protected_images=None,
        ca=ca,
        recipient=None,
        edge=dict(original=None, fenced=None, open=None, compose_baseline=None),
        markers=dict(platform='V20_PLATFORM_GENERATION', merchant='V20_MERCHANT_GENERATION'),
        stripe=dict(id=None, url=evidence.WEBHOOK, events=None),
        relay_ip='192.168.64.254',
        auxiliary=dict(services.AUXILIARY_REFS),
    )


def arguments(argv):
    p = argparse.ArgumentParser(allow_abbrev=False)
    sub = p.add_subparsers(dest='action', required=True)
    sub.add_parser('worksheet', allow_abbrev=False).add_argument('kind', choices=['inputs', *evidence.CHECKS])
    for action in ('inputs', 'plan', 'check', 'activate', 'status', 'recover'):
        cmd = sub.add_parser(action, allow_abbrev=False)
        if action == 'check':
            cmd.add_argument('--plan', required=True)
        if action in ('activate', 'recover'):
            cmd.add_argument('--approve', required=True)
            cmd.add_argument('--accept-no-auto-rollback', action='store_true', required=True)
        if action == 'recover':
            cmd.add_argument('--at', choices=sorted(set(PHASES + ABORT)), required=True)
            cmd.add_argument('--journal', required=True)
            cmd.add_argument('--abort', action='store_true')
    return p.parse_args(argv)


def main(argv):
    args = arguments(argv)
    need(
        os.geteuid() == 0
        and socket.gethostname() == 'zile-digital'
        and sys.flags.isolated
        and sys.flags.dont_write_bytecode,
        'HOST_IDENTITY',
    )
    os.umask(0o077)
    os.environ.clear()
    os.environ.update(
        PATH='/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin', HOME='/root', LC_ALL='C'
    )
    package = Path(sys.argv[0])
    raw = evidence.protected_bytes(package, 16777216)
    with zipfile.ZipFile(package) as archive:
        bundle = json.loads(archive.read('bundle.json'), object_pairs_hook=evidence.unique)
    bundle['bundle_sha256'] = deploy.sha(raw)
    need(
        digest(bundle['candidate']) == digest(CANDIDATE_EXPECTED)
        and bundle['local_backup']
        and bundle['local_cipher'] == evidence.CIPHER,
        'BUNDLE_IDENTITY',
    )
    if args.action == 'worksheet':
        return skeleton(args.kind)
    if args.action == 'status':
        if not os.path.lexists(STATE):
            return {'state': 'absent'}
        private(STATE, True)
        abort = Journal(STATE, ABORT, 'abort.json')
        result = (abort if abort.doc else Journal(STATE, PHASES)).status()
        return dict(result, aborting=bool(abort.doc))
    private(INPUT, True)

    def load():
        return Host(bundle, evidence.read(INPUT / 'inputs.json'))

    if args.action == 'inputs':
        return {'binding': load().inputs}
    if args.action in ('plan', 'check'):
        plan = load().plan()
        need(args.action == 'plan' or args.plan == digest(plan), 'PLAN_DRIFT')
        return dict(
            plan_hash=digest(plan),
            revision=plan['revision'],
            inputs=plan['inputs'],
            images=plan['refs'],
            rollback=plan['rollback'],
            jobs=plan['jobs'],
            phases=plan['phases'],
            activation_authorized=False,
        )
    with exclusive(deploy.BASE) as directory:
        # Retired local-residency is not a successful historical cutover.
        # Refuse the old activation/recovery path until a separately reviewed
        # recovery rehydrates its exact images and reconciles this record.
        need(not os.path.lexists(local_image_retirement(directory)), 'HISTORICAL_IMAGE_RESIDENCY_RETIRED')
        host = load()
        journal = Journal(directory, PHASES)
        if args.action == 'recover':
            return recovery(journal, host, args, directory)
        need(not os.path.lexists(directory / 'abort.json'), 'PRIOR_ABORT')
        journal.begin(host.plan(), args.approve)
        return journal.run(args.approve, host)


def cli():
    try:
        print(json.dumps(main(sys.argv[1:]), sort_keys=True))
    except Exception as exc:
        code = (
            str(exc)
            if isinstance(exc, RuntimeError) and re.fullmatch('[A-Z0-9_]+', str(exc))
            else type(exc).__name__
        )
        print('COORDINATED_BLOCKED=' + code, file=sys.stderr)
        sys.exit(1)
