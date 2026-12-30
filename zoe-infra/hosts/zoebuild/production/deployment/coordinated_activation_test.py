"""Offline V20E21 tests. No SSH, production Docker socket or provider dispatch."""

from contextlib import redirect_stdout
import copy
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import time
import unittest
from unittest.mock import patch, Mock

import coordinated_activation as a
import coordinated_candidate as candidate
import coordinated_database as db
import coordinated_evidence as ev
import coordinated_services as svc
import coordinated_fence as fence
from coordinated_contracts import CANDIDATE_EXPECTED as C, REQUIRED_TRUE, REQUIRED_FALSE
from coordinated_journal import Journal, digest, exclusive
import deploy


class Interrupted(Exception):
    pass


class Simulation:
    """Deterministic external effects, distinct from the on-disk production journal."""

    def __init__(self, phases):
        self.phases = phases
        self.effects = []
        self.interrupt = None

    def at(self, phase, point):
        if self.interrupt == (phase, point):
            self.interrupt = None
            raise Interrupted()

    def guard(self, doc):
        done = a.stage(doc)
        if self.effects[: len(done)] != done:
            raise RuntimeError('prefix')
        if len(self.effects) > len(done) and not doc['pending']:
            raise RuntimeError('unrecorded effect')

    def before(self, phase):
        self.at(phase, 'before')
        return {'index': len(self.effects)}

    def reconcile(self, intent):
        self.at(intent['phase'], 'recover')

    def observe(self, intent):
        return 'after' if intent['phase'] in self.effects else 'before'

    def apply(self, intent):
        phase = intent['phase']
        self.at(phase, 'intent')
        if self.effects != list(self.phases[: self.phases.index(phase)]):
            raise RuntimeError('order')
        self.effects.append(phase)
        self.at(phase, 'effect')

    def verify(self, intent):
        self.at(intent['phase'], 'verified')
        return intent['phase']


class TestJournal(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name).resolve()

    def test_every_boundary(self):
        for phases in (a.PHASES, a.ABORT):
            with exclusive(self.base) as folder:
                host = Simulation(phases)
                filename = phases[0] + '.json'
                journal = Journal(folder, phases, filename)
                plan = {'revision': ev.REVISION, 'phases': list(phases)}
                journal.begin(plan, digest(plan))
                for phase in phases:
                    for point in ('before', 'intent', 'effect', 'verified'):
                        with self.subTest(phase=phase, point=point):
                            host.interrupt = (phase, point)
                            with self.assertRaises(Interrupted):
                                journal.run(digest(plan), host)
                            journal = Journal(folder, phases, filename)
                            self.assertEqual(journal.status()['next'], phase)
                self.assertEqual(journal.run(digest(plan), host)['state'], 'complete')
                self.assertEqual(host.effects, list(phases))

    def test_lock_and_approval(self):
        with exclusive(self.base) as directory:
            with self.assertRaisesRegex(RuntimeError, 'ALREADY_RUNNING'):
                with exclusive(self.base):
                    self.fail()
            j = Journal(directory, a.PHASES)
            with self.assertRaises(RuntimeError):
                j.begin({}, '0' * 64)
            j.begin({}, digest({}))
            with self.assertRaises(RuntimeError):
                j.begin({}, digest({}))
            with self.assertRaises(RuntimeError):
                j.run('1' * 64, Simulation(a.PHASES))
            value = ev.read(j.path)
            value['plan']['unexpected'] = True
            deploy.atomic(j.path, value)
            with self.assertRaises(RuntimeError):
                Journal(directory, a.PHASES)

    def test_hash_changes_block_recovery(self):
        j = Journal(self.base, a.PHASES)
        j.begin({}, digest({}))
        args = Mock(approve=digest({}), at='fence', journal='f' * 64, abort=False)
        with self.assertRaisesRegex(RuntimeError, 'RECOVERY_SCOPE'):
            a.recovery(j, Mock(), args, self.base)

    def test_ambiguous_outcome_not_retried(self):
        j = Journal(self.base, a.PHASES)
        j.begin({}, digest({}))
        host = Mock()
        host.before.return_value = {}
        host.observe.return_value = 'unknown'
        with self.assertRaisesRegex(RuntimeError, 'AMBIGUOUS'):
            j.run(digest({}), host)
        host.apply.assert_not_called()
        self.assertEqual(Journal(self.base, a.PHASES).status()['pending'], 'fence')

    def test_dupes_links_modes(self):
        p = self.base / 'input'
        p.write_text('{"active":true,"active":false}')
        p.chmod(0o600)
        with self.assertRaises(RuntimeError):
            ev.read(p)
        p.write_text('{}')
        link = self.base / 'link'
        link.symlink_to(p)
        with self.assertRaises(OSError):
            ev.read(link)
        os.link(p, self.base / 'hard')
        with self.assertRaises(RuntimeError):
            ev.read(p)
        deploy.atomic(p, {})
        p.chmod(0o640)
        with self.assertRaises(RuntimeError):
            ev.read(p)

    def test_provider_and_retry_failures(self):
        stripe = dict(url=ev.WEBHOOK, id='we_123', events=['invoice.paid'])
        s = dict(
            stripe,
            live=True,
            enabled=True,
            in_place_approved=True,
            secret_continuity=True,
            single_delivery_route=True,
            retry_enabled=True,
            delivery_reviewed=True,
            masyglink_unchanged=True,
            unresolved=[],
            retry_ids=[],
        )
        s['url'] = ev.TARGET
        data = dict(
            stripe=s,
            binding='pin',
            stage='smoke',
            revision=ev.REVISION,
            timestamp=int(time.time()),
            checks=dict.fromkeys(ev.CHECKS['smoke'], True),
            uncertain=[],
            outcomes=[],
            artifacts={},
        )
        p = self.base / 'provider.evidence'
        deploy.atomic(p, {'synthetic': True})
        data['artifacts'][p.name] = deploy.sha(p.read_bytes())

        def run(value):
            deploy.atomic(self.base / 'smoke.json', value)
            return ev.gate(self.base, 'smoke', 'pin', stripe)

        self.assertEqual(run(data), digest(data))
        for mutation in (
            dict(url=ev.WEBHOOK),
            dict(unresolved=['id']),
            dict(retry_ids=['evt_1']),
            dict(events=['*']),
            dict(id='we_2'),
            dict(secret_continuity=False),
        ):
            with self.assertRaises(RuntimeError):
                run(dict(data, stripe=dict(s, **mutation)))
        for mutation in (dict(uncertain=['payment']), dict(binding='other'), dict(timestamp=0)):
            with self.assertRaises(RuntimeError):
                run(dict(data, **mutation))

    @unittest.skipUnless(shutil.which('age') and shutil.which('age-keygen'), 'age required')
    def test_real_age_round_trip(self):
        identity = self.base / 'identity'
        subprocess.run(['age-keygen', '-o', str(identity)], check=True, capture_output=True)
        recipient = subprocess.check_output(['age-keygen', '-y', str(identity)], text=True).strip()
        real = db.command

        def local(args, *x, **kw):
            if args[0] == 'age':
                return real(args, *x, **kw)
            self.assertIn('exec', args)
            return b'PGDMPsynthetic' if 'pg_dump' in args else b'zoeskoul_app'

        with patch.object(db, 'command', side_effect=local):
            ev.backup(self.base, 'plan', recipient, 'snapshot')
        folder = self.base / 'backup'
        meta = ev.read(folder / 'proof.json')
        path = folder / 'snapshot.age'
        self.assertEqual(ev.verify_offhost(path, identity, 'plan', meta['cipher']), meta['confirmation'])
        with self.assertRaises(RuntimeError):
            ev.verify_offhost(path, identity, 'different', meta['cipher'])
        path.write_bytes(path.read_bytes()[:-1])
        with self.assertRaises(RuntimeError):
            ev.verify_offhost(path, identity, 'plan', meta['cipher'])


class TestGates(unittest.TestCase):
    def test_exact_private_wireguard_ports(self):
        for n, target, published in ((svc.AUTH, 33004, '33004'), (svc.SIGNER, 8090, '33005')):
            service = svc.Services.__new__(svc.Services)
            service.specs = {n: {'service': 'transport'}}
            service.refs = {n: 'pinned'}
            service.compose = lambda n: []
            service.overlay = lambda n, g: b''
            service.webnet = 'web-ingress'
            names = {k for k, (_, members) in svc.NETS.items() if n in members}
            port = dict(host_ip='10.203.1.1', mode='ingress', protocol='tcp', published=published, target=target)
            spec = dict(image='pinned', networks=dict.fromkeys(names), ports=[port], healthcheck={'test': ['CMD', 'true']})
            doc = dict(services={'transport': spec}, networks={k: {'name': k} for k in names})
            with patch.object(db, 'command', return_value=json.dumps(doc)):
                self.assertEqual(service.render(n, {})[0]['ports'], [port])
            for ports in ([], [dict(port, host_ip='0.0.0.0')], [dict(port, published='1')],
                          [dict(port, protocol='udp')], [port, port], [dict(port, target=1)]):
                bad = copy.deepcopy(doc)
                bad['services']['transport']['ports'] = ports
                with patch.object(db, 'command', return_value=json.dumps(bad)), self.assertRaisesRegex(RuntimeError, 'UNSAFE_COMPOSE'):
                    service.render(n, {})
            binds = {str(target) + '/tcp': [{'HostIp': '10.203.1.1', 'HostPort': published}]}
            row = {'HostConfig': {'PortBindings': binds}, 'NetworkSettings': {'Ports': binds}}
            self.assertTrue(svc.live_ports_match(n, row))
            for section, key in (('HostConfig', 'PortBindings'), ('NetworkSettings', 'Ports')):
                bad = copy.deepcopy(row)
                bad[section][key] = {str(target) + '/tcp': [{'HostIp': '0.0.0.0', 'HostPort': published}]}
                self.assertFalse(svc.live_ports_match(n, bad))
            self.assertFalse(svc.live_ports_match(svc.PAYMENT, row))
        link = [{'ifname': 'wg-zoebuild', 'linkinfo': {'info_kind': 'wireguard'}, 'addr_info': [{'family': 'inet', 'local': '10.203.1.1'}]}]
        with patch.object(db, 'command', return_value=json.dumps(link)):
            svc.check_private_interface(svc.AUTH)
        link[0]['addr_info'][0]['local'] = '10.203.1.2'
        with patch.object(db, 'command', return_value=json.dumps(link)), self.assertRaisesRegex(RuntimeError, 'PRIVATE_TRANSPORT_INTERFACE'):
            svc.check_private_interface(svc.SIGNER)

    def test_provider_keys_scoped_by_service(self):
        env = dict.fromkeys(['LEARNOIR_STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET',
                             'PAYMENT_KEY_WORKER', 'PAYMENT_KEY_COMMERCE',
                             'PAYMENT_KEY_WEB', 'PAYMENT_KEY_ZOEBUILD'], 'synthetic')
        self.assertEqual(svc.forbidden_provider_keys(svc.PAYMENT, env), [])
        self.assertEqual(set(svc.forbidden_provider_keys(svc.APP, env)), set(env) - {'PAYMENT_KEY_ZOEBUILD'})
        self.assertEqual(set(svc.forbidden_provider_keys(svc.WEB, env)), set(env) - {'PAYMENT_KEY_WEB'})
        for n in (svc.ACCOUNTS, svc.WORKER, svc.SIGNER, svc.AUTH, svc.SOCIAL, svc.PRIVATE, svc.RELAY):
            self.assertEqual(set(svc.forbidden_provider_keys(n, env)), set(env))
        self.assertEqual(svc.forbidden_provider_keys(svc.WORKER, dict.fromkeys(env, '')), [])

    def test_historical_compose_all_profiles(self):
        spec = dict(project='p', working_directory='/work', compose_files=['/old', '/pending'], env_file='/private/env', service='app')
        expected = {'services': {'app': {}, 'profiled_worker': {}}}
        with patch.object(svc.db, 'command', return_value=json.dumps(expected).encode()) as command:
            self.assertEqual(svc.render_historical_compose(spec, ['/old']), expected)
            args = command.call_args.args[0]
            self.assertEqual(args[-7:], ['--env-file', '/private/env', '--profile', '*', 'config', '--format', 'json'])
            self.assertIn('/old', args)
            self.assertNotIn('/pending', args)

    def test_immutable_artifact(self):
        candidate.verify_artifact(C, C['run_id'], 1)
        for key in C['images']:
            value = copy.deepcopy(C)
            value['images'][key] = value['tags'][key]
            with self.assertRaises(RuntimeError):
                candidate.verify_artifact(value, C['run_id'], 1)
        for k, v in [
            ('schema', True),
            ('run_attempt', 2),
            ('activation_authorized', True),
            ('revision', 'a' * 40),
        ]:
            with self.assertRaises(RuntimeError):
                candidate.verify_artifact(dict(C, **{k: v}), C['run_id'], 1)

    def test_rehearsals(self):
        for tag in ('V20E17', 'V20E18', 'V20E20R2'):
            doc = dict(
                revision=ev.REVISION,
                database_system_id=db.SYSTEM,
                ledger_sha256=db.LEDGER,
                backup_sha256=dict(zip(ev.MEMBERS, (ev.DUMP, ev.ROLES))),
                clone_system_id='1234567890123456789',
                candidate_image=C['images']['app_image'],
            )
            if tag == 'V20E17':
                doc.pop('candidate_image')
            doc.update(dict.fromkeys(REQUIRED_TRUE[tag], True))
            doc.update(dict.fromkeys(REQUIRED_FALSE[tag], False))
            ev.validate(tag, doc)
            for key in doc:
                with self.subTest(tag=tag, key=key):
                    if tag == 'V20E17' and key == 'candidate_image':
                        continue
                    with self.assertRaises((TypeError, RuntimeError)):
                        ev.validate(tag, dict(doc, **{key: 0}))

    def test_candidate_wrapper_and_unexpected_fields(self):
        stamp = '2026-01-01T00:00:00+00:00'
        doc = dict(
            schema=1,
            phase='images-verified',
            activation_authorized=False,
            candidate=C,
            candidate_sha256='a' * 64,
            host='zile-digital',
            observed_at=stamp,
            available_bytes=123,
            images={
                key: dict(
                    reference=value,
                    image_id='sha256:' + 'b' * 64,
                    revision=ev.REVISION,
                    size_bytes=100,
                    platform='linux/amd64',
                )
                for key, value in C['images'].items()
            },
            accounts_production_origin_probe='PASS',
            container_baseline={'/web': ['a' * 64, 'sha256:' + 'b' * 64, 'running', stamp, 0]},
        )
        ev.validate('V20E9', doc)
        for change in (
            dict(activation_authorized=0),
            dict(schema=True),
            dict(images={}),
            dict(unapproved=True),
            dict(accounts_production_origin_probe='FAILED'),
        ):
            with self.assertRaises(RuntimeError):
                ev.validate('V20E9', dict(doc, **change))

    def test_ledger_drift(self):
        state = dict(
            system_id=db.SYSTEM,
            database='zoeskoul',
            version=170004,
            replica=False,
            read_only='on',
            authority_table=False,
            admission_table=False,
            migrations=[],
        )
        with self.assertRaisesRegex(RuntimeError, 'LEDGER_DRIFT'):
            db.ledger(state, db.MIGRATIONS)
        with patch.object(db, 'LEDGER', deploy.sha(b'\n')):
            for n, (name, pin) in enumerate(db.MIGRATIONS.items()):
                self.assertEqual(db.ledger(state, db.MIGRATIONS), n)
                state['migrations'].append(dict(name=name, checksum=pin, state='applied'))
                state['authority_table' if not n else 'admission_table'] = True
            self.assertEqual(db.ledger(state, db.MIGRATIONS), 2)
            for key, value in [('state', 'unfinished'), ('checksum', 'f' * 64)]:
                bad = copy.deepcopy(state)
                bad['migrations'][0][key] = value
                with self.assertRaises(RuntimeError):
                    db.ledger(bad, db.MIGRATIONS)

    def test_partial_domain_and_admissions(self):
        state = dict(
            rows=[['platform', 1, 'frozen', 'live']], audit=[['platform', 1, 'frozen', db.OPERATOR]], admissions=0
        )
        self.assertEqual(db.authority_index(state), 1)
        for value in (dict(admissions=1), dict(rows=[['platform', 2, 'payment', 'live']]), dict(audit=[])):
            with self.assertRaises(RuntimeError):
                db.authority_index(dict(state, **value))
        done = ['migrate', 'roles', 'frozen-platform']
        a.validate_prefix(done, 'frozen-merchant', (2, True, 2))
        with self.assertRaises(RuntimeError):
            a.validate_prefix(done, 'frozen-merchant', (2, True, 3))

    def test_live_admissions_only_after_complete_assignment(self):
        full = dict(rows=sorted({d: [d, g, o, 'live'] for d, g, o in db.TRANSITIONS}.values()),
                    audit=[[d, g, o, db.OPERATOR] for d, g, o in db.TRANSITIONS], admissions=1)
        with self.assertRaisesRegex(RuntimeError, 'PAYMENT_NOT_DRAINED'):
            db.authority_index(full)
        self.assertEqual(db.authority_index(full, require_drained=False), 4)
        partial = dict(rows=[['platform', 1, 'frozen', 'live']],
                       audit=[['platform', 1, 'frozen', db.OPERATOR]], admissions=1)
        with self.assertRaisesRegex(RuntimeError, 'PAYMENT_NOT_DRAINED'):
            db.authority_index(partial, require_drained=False)
        with self.assertRaisesRegex(RuntimeError, 'AUTHORITY_DRIFT'):
            db.authority_index(dict(full, audit=[]), require_drained=False)

    def test_credential_failure(self):
        for url in (
            b'postgresql://zoeskoul_app:secret@localhost/zoeskoul',
            b'postgresql://zoeskoul_payment:secret@zoeskoul-postgres17:5432/zoeskoul?options=role',
            b'postgresql://zoeskoul_payment:short@zoeskoul-postgres17:5432/zoeskoul',
        ):
            with self.assertRaises(RuntimeError):
                db.credential(url, db.RUNTIME)

    def test_canonical_migration_sslmode(self):
        prefix = 'postgresql://zoeskoul_migrate:fixture@zoeskoul-postgres17:5432/zoeskoul'
        for suffix in ('', '?schema=public', '?sslmode=prefer', '?sslmode=disable',
                       '?schema=public&sslmode=disable', '?sslmode=prefer&schema=public'):
            with self.subTest(suffix=suffix):
                url = prefix + suffix
                self.assertEqual(db.credential((url + '\n').encode(), db.authority.LOGIN_ROLE), url)
        for suffix in ('?sslmode=require', '?sslmode=invalid', '?sslmode=',
                       '?sslmode=disable&sslmode=prefer', '?schema=public&schema=public',
                       '?sslmode=disable&host=other', '?sslmode=disable&options=-crole=other',
                       '?sslmode=disable&', '?schema=other', '?sslmode=disable#fragment'):
            with self.subTest(suffix=suffix), self.assertRaisesRegex(RuntimeError, 'LOGIN_DESCRIPTOR'):
                db.credential((prefix + suffix).encode(), db.authority.LOGIN_ROLE)
        for role in (db.RUNTIME, db.OPERATOR):
            url = f'postgresql://{role}:' + 'a' * 48 + '@zoeskoul-postgres17:5432/zoeskoul?sslmode=disable'
            with self.assertRaisesRegex(RuntimeError, 'LOGIN_DESCRIPTOR'):
                db.credential(url.encode(), role)

    def test_cron_preserves_other_jobs(self):
        raw = b'@daily /other\n0 3 * * 0 ' + fence.WEEKLY.encode() + b'\n'
        original, held = fence.cron(raw)
        self.assertEqual(original, raw)
        self.assertEqual(fence.cron(held)[0], raw)
        self.assertTrue(held.startswith(b'@daily /other\n'))
        with self.assertRaises(RuntimeError):
            fence.cron(raw * 2)
        jobs = fence.Jobs(
            dict(
                timer='zoebuild-billing.timer',
                hold=dict(timer=True, weekly=True),
                dependencies={fence.MONITOR: '', fence.WEEKLY: ''},
            )
        )
        with (
            patch.object(fence, 'command', return_value=fence.WEEKLY.encode()),
            patch.object(jobs, 'show', return_value='inactive'),
        ):
            self.assertFalse(jobs.idle())

    def test_prepared_and_unknown_clients(self):
        for data in (dict(prepared=1, clients=[]), dict(prepared=0, clients=[['unknown', None, 'idle']])):
            with patch.object(db, 'query', return_value=data), self.assertRaises(RuntimeError):
                a.sessions({})
        extra = {
            'Config': {'Env': ['DATABASE_URL=postgresql://zoeskoul_app@foo/zoeskoul']},
            'NetworkSettings': {'Networks': {}},
        }
        with self.assertRaises(RuntimeError):
            svc.inventory_check({'extra': extra}, [])

    def test_caddy_scope_and_network(self):
        with self.assertRaises(RuntimeError):
            svc.networks({}, {k: dict(driver='host', internal=True, members=[]) for k in svc.NETS})
        doc = dict(
            apps=dict(http=dict(servers=dict(public=dict(routes=[{'match': [{'host': ['other.site']}]}]))))
        )
        self.assertEqual(fence.unrelated(doc), doc)
        with (
            patch.object(fence.Edge, 'state', return_value=('open', 'original')),
            self.assertRaises(RuntimeError),
        ):
            fence.Edge.__new__(fence.Edge).probe('open')
        self.assertFalse(
            svc.healthy(
                {'State': dict(Running=True, OOMKilled=False, Restarting=False, Health={'Status': 'unhealthy'})}
            )
        )

    def test_ingress_exact_host_and_log_scope(self):
        other = {'match': [{'host': ['other.site']}], 'handle': [{'handler': 'reverse_proxy'}]}
        origin = {'match': [{'host': ['origin-web.zoeskoul.com']}], 'handle': [{'handler': 'reverse_proxy'}]}
        base = {'apps': {'http': {'servers': {'public': {'routes': [other, origin],
            'logs': {'logger_names': {'other.site': ['log0'], 'origin-web.zoeskoul.com': ['log1']},
                     'default_logger_name': 'log0'}}}}}}
        target = copy.deepcopy(base)
        server = target['apps']['http']['servers']['public']
        server['routes'][1]['handle'] = [{'handler': 'static_response', 'status_code': 503}]
        server['routes'].append({'match': [{'host': ['payments.zoeskoul.com']}]})
        server['logs']['logger_names']['payments.zoeskoul.com'] = ['log2']
        server['logs']['skip_hosts'] = ['accounts.zoeskoul.com']
        self.assertEqual(fence.unrelated(base), fence.unrelated(target))
        for key, value in [('logger_names', {'other.site': ['changed']}),
                           ('skip_hosts', ['other.site']), ('default_logger_name', 'changed')]:
            bad = copy.deepcopy(target)
            bad['apps']['http']['servers']['public']['logs'][key] = value
            self.assertNotEqual(fence.unrelated(base), fence.unrelated(bad))
        bad = copy.deepcopy(target)
        bad['apps']['http']['servers']['public']['routes'][0]['handle'] = []
        self.assertNotEqual(fence.unrelated(base), fence.unrelated(bad))
        for match in ([{'host': ['origin-web.zoeskoul.com', 'other.site']}],
                      [{'host': ['origin-web.zoeskoul.com']}, {'path': ['/*']}]):
            bad = copy.deepcopy(target)
            bad['apps']['http']['servers']['public']['routes'][1]['match'] = match
            with self.assertRaisesRegex(RuntimeError, 'MIXED_INGRESS_SCOPE'):
                fence.unrelated(bad)

    def test_origin_webhook_probe(self):
        edge = fence.Edge.__new__(fence.Edge)
        for mode, codes in [('fenced', [b'503', b'503', b'404', b'503']),
                            ('open', [b'404', b'404', b'404', b'400'])]:
            with patch.object(edge, 'state', return_value=(mode, mode)), \
                    patch.object(fence, 'command', side_effect=codes) as run:
                edge.probe(mode)
                self.assertEqual(run.call_count, 4)
                self.assertIn('https://origin-web.zoeskoul.com/api/stripe/webhook', run.call_args_list[1].args[0])
            with patch.object(edge, 'state', return_value=(mode, mode)), \
                    patch.object(fence, 'command', side_effect=[codes[0], b'200']), \
                    self.assertRaisesRegex(RuntimeError, 'INGRESS_PROBE'):
                edge.probe(mode)

    def test_payment_template_contract(self):
        path = ev.PREP / 'payment.generations.PENDING.override.yml'
        pin = 'a' * 64
        meta = dict(path=str(path), sha256=pin, service='payment', requires_generations=True)
        prep = {'templates': {'web': {}, 'payment_generations': meta}}
        cfg = {'services': {svc.PAYMENT: {'service': 'payment'}}}
        with patch.object(ev, 'checked', return_value=pin) as checked:
            self.assertEqual(ev.payment_template(prep, {'web'}, cfg), {str(path): pin})
            checked.assert_called_once_with(path, pin)
            for bad in (dict(meta, path='/wrong'), dict(meta, service='wrong'), dict(meta, requires_generations=False)):
                with self.assertRaises(RuntimeError):
                    ev.payment_template({'templates': {'web': {}, 'payment_generations': bad}}, {'web'}, cfg)
            with self.assertRaises(RuntimeError):
                ev.payment_template({'templates': {'web': {}}}, {'web'}, cfg)

    def test_full_generation_interpolation(self):
        service = svc.Services.__new__(svc.Services)
        service.specs = {svc.PAYMENT: {'service': 'payment'}, svc.WEB: {'service': 'web'}}
        service.cfg = {'markers': {'merchant': 'V20_MERCHANT_GENERATION', 'platform': 'V20_PLATFORM_GENERATION'}}
        raw = b'services:\n  payment:\n    environment: {"PAYMENT_PLATFORM_GENERATION":"${V20_PLATFORM_GENERATION:?operator must select live generation after drain}","PAYMENT_MERCHANT_GENERATION":"${V20_MERCHANT_GENERATION:?operator must select live generation after drain}"}\n'
        gens = {'platform': 2, 'merchant': 3}
        with patch.object(svc, 'protected_bytes', return_value=raw) as source:
            rendered = service.overlay(svc.PAYMENT, gens)
            self.assertIn(b'"PAYMENT_PLATFORM_GENERATION":"2"', rendered)
            self.assertIn(b'"PAYMENT_MERCHANT_GENERATION":"3"', rendered)
            self.assertNotIn(b'${', rendered)
            source.assert_called_once_with(ev.PREP / 'payment.generations.PENDING.override.yml')
        with patch.object(svc, 'protected_bytes', return_value=raw + raw), self.assertRaises(RuntimeError):
            service.overlay(svc.WEB, gens)
        with patch.object(svc, 'protected_bytes', return_value=b'V20_PLATFORM_GENERATION'), self.assertRaises(RuntimeError):
            service.overlay(svc.PAYMENT, gens)
        self.assertEqual(service.overlay(svc.PRIVATE, gens), b'')

    def test_certificate_scope(self):
        with tempfile.TemporaryDirectory() as folder:
            p = Path(folder).resolve() / 'combined-ca.pem'
            p.write_bytes(b'certificate fixture')
            p.chmod(0o444)
            pin = deploy.sha(p.read_bytes())
            with patch.object(ev, 'CA_PATH', p):
                if os.geteuid() == 0:
                    self.assertEqual(ev.checked(p, pin), pin)
                else:
                    with self.assertRaises(RuntimeError):
                        ev.checked(p, pin)
                with self.assertRaises(RuntimeError):
                    ev.protected_bytes(p)
                with self.assertRaises(RuntimeError):
                    ev.protected_bytes(p.with_name('secret'), public_certificate=True)
                p.chmod(0o666)
                with self.assertRaises(RuntimeError):
                    ev.checked(p, pin)

    def test_existing_edge_override_atomic_install(self):
        with tempfile.TemporaryDirectory() as folder, patch.object(ev.pwd, 'getpwnam', return_value=Mock(pw_uid=os.geteuid())):
            root = Path(folder).resolve()
            current, baseline = root / 'override.yml', root / 'baseline.yml'
            current.write_bytes(b'old network override')
            current.chmod(0o644)
            baseline.write_bytes(current.read_bytes())
            baseline.chmod(0o600)
            service = svc.Services.__new__(svc.Services)
            service.edge_path = lambda: current
            service.cfg = {'edge': {'compose_baseline': str(baseline)}, 'files': {str(baseline): 'pin'}, 'dependencies': {}}
            service.overlay = lambda *args: b'new network override'
            self.assertFalse(service.edge_installed())
            service.install_edge()
            self.assertTrue(service.edge_installed())
            self.assertEqual(baseline.read_bytes(), b'old network override')
            self.assertEqual(current.stat().st_mode & 0o777, 0o644)
            with self.assertRaises(RuntimeError):
                service.install_edge()
            current.write_bytes(b'foreign content')
            with self.assertRaises(RuntimeError):
                service.edge_installed()

    def test_edge_merge_preserves_original_networks(self):
        service = svc.Services.__new__(svc.Services)
        service.specs = {svc.EDGE: {'service': 'caddy'}}
        service.compose = lambda n: []
        service.edge_baseline = lambda: Path('/baseline')
        service.overlay = lambda *args: b'new network override'
        old = {'services': {'caddy': {'image': 'caddy:2', 'networks': {'public': None, 'editor': {}}}},
               'networks': {'public': {'name': 'public', 'external': True}, 'editor': {'name': 'zoebuild-editor-ingress', 'external': True}}}
        new = copy.deepcopy(old)
        new['services']['caddy']['networks']['private'] = {}
        new['networks']['private'] = {'name': 'private', 'external': True}
        nets = {'public': {}, 'zoebuild-editor-ingress': {}, 'private': {}}
        with patch.object(db, 'command', side_effect=[json.dumps(old), json.dumps(new)]):
            service.check_edge_merge(new['services']['caddy'], nets)
        for bad in (dict(nets, public={'aliases': ['bad']}), {'public': {}, 'private': {}}):
            with patch.object(db, 'command', return_value=json.dumps(old)), self.assertRaises(RuntimeError):
                service.check_edge_merge(new['services']['caddy'], bad)
        changed = copy.deepcopy(new)
        changed['networks']['editor']['external'] = False
        with patch.object(db, 'command', side_effect=[json.dumps(old), json.dumps(changed)]), self.assertRaises(RuntimeError):
            service.check_edge_merge(new['services']['caddy'], nets)

    def test_auxiliary_adoption_identity_and_no_recreation(self):
        service = svc.Services.__new__(svc.Services)
        service.specs = {svc.RELAY: {'project': 'zoeskoul-stripe-egress', 'service': 'relay', 'working_directory': '/var/lib/zoebuild-deploy/v20e3-stripe-relay', 'compose_files': ['/var/lib/zoebuild-deploy/v20e3-stripe-relay/compose.json']}}
        service.refs = svc.AUXILIARY_REFS
        spec = service.specs[svc.RELAY]
        source = spec['working_directory'] + '/relay.cjs'
        service.cfg = {'relay_ip': '192.168.64.254', 'files': {}, 'dependencies': {source: 'pin'}}
        networks = {svc.STRIPE: {'IPAddress': '192.168.64.254'}, 'zoeskoul-stripe-relay-outbound': {'IPAddress': '192.168.80.2'}}
        row = {'Id': 'adopted', 'Image': 'image-id', 'Config': {'Image': service.refs[svc.RELAY], 'Env': ['KEY=value'], 'Cmd': ['node','/run/stripe-relay.cjs'], 'Labels': {'com.docker.compose.project': spec['project'], 'com.docker.compose.service': spec['service'], 'com.docker.compose.project.working_dir': spec['working_directory'], 'com.docker.compose.project.config_files': ','.join(spec['compose_files'])}}, 'State': {'Running': True, 'Restarting': False, 'OOMKilled': False}, 'HostConfig': {'Privileged': False, 'RestartPolicy': {'Name': 'unless-stopped'}}, 'NetworkSettings': {'Networks': networks, 'Ports': {}}, 'Mounts': [{'Type': 'bind', 'Source': source, 'Destination': '/run/stripe-relay.cjs', 'RW': False}]}
        rendered = {'environment': {'KEY': 'value'}, 'command': ['node','/run/stripe-relay.cjs'], 'volumes': [{'type': 'bind', 'source': source, 'target': '/run/stripe-relay.cjs', 'read_only': True}]}
        self.assertEqual(service.verify_adopted(svc.RELAY, row, rendered, networks, 'image-id'), 'adopted')
        for field in ('image', 'address', 'mount', 'label', 'privileged', 'unpinned'):
            altered = copy.deepcopy(row)
            cfg = copy.deepcopy(service.cfg)
            if field == 'image': altered['Image'] = 'different'
            if field == 'address': altered['NetworkSettings']['Networks'][svc.STRIPE]['IPAddress'] = '192.168.64.253'
            if field == 'mount': altered['Mounts'][0]['RW'] = True
            if field == 'label': altered['Config']['Labels']['com.docker.compose.service'] = 'wrong'
            if field == 'privileged': altered['HostConfig']['Privileged'] = True
            if field == 'unpinned': service.cfg['dependencies'] = {}
            with self.assertRaises(RuntimeError):
                service.verify_adopted(svc.RELAY, altered, rendered, networks, 'image-id')
            service.cfg = cfg
        with patch.object(db, 'command') as command, self.assertRaises(RuntimeError):
            service.start(svc.RELAY, {'platform': 2, 'merchant': 2})
        command.assert_not_called()

    def test_protect_retention(self):
        repo = 'ghcr.io/example/app'
        ids = ['sha256:' + x * 64 for x in 'abcde']
        images = [dict(Id=i, RepoDigests=[repo + '@' + i]) for i in ids]
        result = svc.retention.plan(repo, images, {ids[2]}, {ids[0]}, {ids[1]}, {ids[3]}, accepted=True)
        self.assertEqual([r['image_id'] for r in result['images'] if r['action'] != 'keep'], [ids[4]])
        result = svc.retention.plan(repo, images, set(), {ids[0]}, {ids[1]})
        self.assertEqual(result['eligible_count'], 0)


class Integration(unittest.TestCase):
    """Run the real phase dispatcher against isolated service and database doubles."""

    def exercise(self, fail=None, active_after_open=False):
        with tempfile.TemporaryDirectory() as name, redirect_stdout(io.StringIO()):
            folder = Path(name).resolve()
            host = a.Host.__new__(a.Host)
            host.root = host.directory = folder
            host.completed = {}
            host.aborting = False
            host.inputs = 'inputs'
            host.files = lambda: 'inputs'
            host.cfg = {'stripe': {}, 'recipient': 'synthetic', 'relay_ip': 'private'}
            host.edge = Mock(pins={'original': 'before', 'fenced': 'closed', 'open': 'after'})
            edge = ['original']
            host.edge.state = lambda: (edge[0], edge[0])

            def change(old, new):
                self.assertEqual(edge[0], old)
                if fail == 'edge' and new == 'fenced':
                    raise RuntimeError('CADDY')
                edge[0] = new

            host.edge.change = change
            host.edge.probe = lambda mode: self.assertEqual(mode, edge[0])
            host.jobs = Mock()
            jobs = dict(timer='active', weekly=True, enabled='enabled', cron='raw', units='unit')
            held = dict(timer='inactive', weekly=False, enabled='disabled')
            current = dict(jobs)
            host.jobs.state = lambda: dict(current)
            host.jobs.idle = lambda: True
            host.jobs.desired = lambda prior, key, hold: held if hold else jobs

            def schedule(key, prior, hold):
                if fail == 'restore' and not hold:
                    raise RuntimeError('RESTORE')
                for k in [key, 'enabled'] if key == 'timer' else [key]:
                    current[k] = (held if hold else prior)[k]

            host.jobs.set = schedule
            host.database = Mock()
            state = [0, False, 0]
            def database_status(require_drained=True):
                if active_after_open and edge[0] == 'open' and require_drained:
                    raise RuntimeError('PAYMENT_NOT_DRAINED')
                return tuple(state)

            host.database.status = database_status
            host.database.migrate = lambda: state.__setitem__(0, 2)
            host.database.provision = lambda: state.__setitem__(1, True)

            def transition(i):
                self.assertEqual(state, [2, True, i])
                self.assertEqual(edge[0], 'fenced')
                state[2] += 1

            host.database.transition = transition
            host.database.fingerprint = lambda: 'changed' if fail == 'financial' and state[0] else 'financial'

            def gate(n):
                if n == fail:
                    raise RuntimeError('REVIEW_FAILED')
                return n

            host.gate = gate

            def query(sql):
                if sql == db.AUTHORITY:
                    entries = db.TRANSITIONS[: state[2]]
                    return dict(
                        rows=sorted({d: [d, g, o, 'live'] for d, g, o in entries}.values()),
                        audit=[[d, g, o, db.OPERATOR] for d, g, o in entries],
                        admissions=int(active_after_open and edge[0] == 'open'),
                    )
                if sql == a.QUIET:
                    return [1] * 7 if active_after_open and edge[0] == 'open' else [0] * 7
                if sql == a.PENDING:
                    return [1] * 5 if active_after_open and edge[0] == 'open' else [0] * 5
                if sql == a.LIVE_INCIDENTS:
                    return [1, 0, 0, 0] if fail == 'live-incident' else [0] * 4
                raise AssertionError(sql)

            def row(n):
                return {
                    'Id': n,
                    'Image': 'image-' + n,
                    'State': dict(
                        Status='running',
                        Running=True,
                        Restarting=False,
                        OOMKilled=False,
                        StartedAt='now',
                        ExitCode=0,
                    ),
                    'RestartCount': 0,
                    'NetworkSettings': {'Networks': {}},
                    'HostConfig': {'RestartPolicy': {'Name': 'always'}},
                }

            live = {n: row(n) for n in (*svc.OLD, *svc.ADOPTED, svc.EDGE, svc.RENEWAL)}
            host.services = Mock(webnet='private')
            host.services.overlay = lambda *args: b'test'
            host.services.edge_installed.return_value = False
            host.services.install_edge.side_effect = lambda: setattr(
                host.services.edge_installed, 'return_value', True
            )
            host.services.render = lambda *args: ({}, {})
            host.services.verify = lambda n, row, *args: row['Id']

            def start(n, g):
                self.assertNotIn(n, svc.ADOPTED)
                self.assertEqual(state, [2, True, 4])
                self.assertEqual(g, {'merchant': 2, 'platform': 2})
                live[n] = row(n + '-new')
                if fail == 'health' and n == svc.PAYMENT:
                    live[n]['State']['Health'] = {'Status': 'unhealthy'}

            host.services.start = start
            nets = {}

            def command(args, *x, **kw):
                verb = args[len(a.checks.D)]
                if verb == 'network':
                    if 'create' in args:
                        nets['private'] = dict(id='net', internal=True, driver='bridge', members=[])
                    else:
                        live[svc.EDGE]['NetworkSettings']['Networks'][args[-2]] = {'Aliases': ['zoeskoul.com']}
                elif verb == 'update':
                    live[args[-1]]['HostConfig']['RestartPolicy']['Name'] = args[-2].split('=')[1]
                elif verb == 'stop':
                    self.assertEqual(edge[0], 'fenced')
                    self.assertFalse(current['weekly'])
                    live[args[-1]]['State'].update(Running=False, Status='exited')
                elif verb == 'start':
                    live[args[-1]]['State'].update(Running=True, Status='running')
                else:
                    raise AssertionError(args)

            plan = dict(
                inputs=host.inputs,
                edge=host.edge.pins,
                untouched=a.untouched(live),
                jobs=jobs,
                originals={n: dict(id=n, policy={'Name': 'always'}, image=live[n]['Image']) for n in svc.OLD},
                networks={},
                images={n: (live[n]['Image'] if n in svc.ADOPTED else row(n + '-new')['Image']) for n in svc.ORDER},
                adopted={n: live[n]['Id'] for n in svc.ADOPTED},
                rendered=dict.fromkeys(svc.ORDER, digest([{}, {}])),
                rollback={'app': 'pin'},
            )
            plan['originals']['app'] = dict(image='old')

            def backup(folder, pin, recipient, financial):
                d = folder / 'backup'
                d.mkdir(mode=0o700)
                deploy.atomic(d / 'snapshot.age', {})
                deploy.atomic(
                    d / 'proof.json',
                    dict(
                        plan=pin,
                        financial=financial,
                        hashes={'ok': True},
                        cipher=deploy.sha((d / 'snapshot.age').read_bytes()),
                        confirmation='checked',
                    ),
                )

            j = Journal(folder, a.PHASES)
            j.begin(plan, digest(plan))
            with (
                patch.object(a, 'sessions'),
                patch.object(svc, 'inventory_check'),
                patch.object(svc, 'networks', return_value={}),
                patch.object(svc, 'rows', side_effect=lambda: live),
                patch.object(svc, 'stripe_endpoint'),
                patch.object(a.checks, 'inspect', return_value=dict(RepoDigests=['pin'], Id='old')),
                patch.object(a.review, 'networks', side_effect=lambda: nets),
                patch.object(db, 'query', side_effect=query),
                patch.object(db, 'command', side_effect=command),
                patch.object(ev, 'backup', side_effect=backup),
                patch.object(ev, 'gate', side_effect=lambda root, n, *args: n),
                patch('builtins.input', return_value='checked'),
                patch.object(svc, 'probes'),
                patch.object(svc, 'cleanup') as cleanup,
            ):
                if fail:
                    with self.assertRaises(RuntimeError):
                        j.run(digest(plan), host)
                    cleanup.assert_not_called()
                    self.assertEqual(
                        edge[0],
                        'original' if fail == 'edge' else 'open' if fail in ('restore', 'smoke', 'live-incident') else 'fenced',
                    )
                    if fail == 'drain':
                        abort = Journal(folder, a.ABORT, 'abort.json')
                        abort.begin(plan, digest(plan))
                        host.aborting = True
                        abort.run(digest(plan), host)
                        self.assertEqual(edge, ['original'])
                        self.assertEqual(current, jobs)
                else:
                    self.assertEqual(j.run(digest(plan), host)['state'], 'complete')
                    self.assertEqual(edge, ['open'])
                    self.assertEqual(current, jobs)
                    self.assertEqual(state, [2, True, 4])
                    cleanup.assert_called_once()

    def test_coordinated_live_activity(self):
        self.exercise(active_after_open=True)
        self.exercise(fail='live-incident', active_after_open=True)

    def test_coordinated(self):
        self.exercise()
        for fail in ('edge', 'drain', 'financial', 'assign', 'health', 'accept', 'restore', 'smoke'):
            with self.subTest(fail=fail):
                self.exercise(fail)


class Packaging(unittest.TestCase):
    def test_isolated_zip_entrypoint(self):
        # Use only temporary synthetic build metadata. Production package()
        # requires a reviewed, pushed main commit and a real GitHub artifact.
        import application_update

        command = Mock()
        command.root = candidate.ROOT

        def blob(args, capture=False):
            path = args[-1].split(':', 1)[1]
            return (command.root / path).read_bytes()

        command.run.side_effect = blob
        with (
            tempfile.TemporaryDirectory() as tmp,
            patch.object(
                candidate,
                'review',
                return_value=dict(candidate=C, tooling_revision=ev.REVISION, artifact_sha256='f' * 64),
            ),
            patch.object(candidate, 'source', return_value=ev.REVISION),
            patch.object(ev, 'local_backup', return_value={'synthetic': True}),
            patch.object(application_update, 'git_migration_inventory', return_value=db.MIGRATIONS),
            redirect_stdout(io.StringIO()),
        ):
            path = Path(tmp) / 'synthetic.pyz'
            candidate.package(command, path)
            import sys

            for cmd in ['plan', 'check', 'activate', 'recover', 'status']:
                result = subprocess.run(
                    [sys.executable, '-I', '-B', str(path), cmd, '--help'], capture_output=True
                )
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertIn(b'usage:', result.stdout)

    def test_reject_bad_cli_approval(self):
        import contextlib

        with contextlib.redirect_stderr(io.StringIO()):
            for args in (
                ['activate'],
                ['activate', '--approve', '0' * 64],
                ['recover', '--approve', '0' * 64, '--accept-no-auto-rollback'],
                ['check'],
                ['plan', '--approve', '0' * 64],
            ):
                with self.assertRaises(SystemExit):
                    a.arguments(args)

    def test_wrong_stripe_destination_or_duplicate(self):
        stripe = dict(url=ev.WEBHOOK, id='we_123', events=['invoice.paid'])
        row = [stripe['id'], ev.TARGET, 'enabled', True, stripe['events']]
        with patch.object(db, 'command', return_value=json.dumps([row])):
            svc.stripe_endpoint(svc.PAYMENT, stripe, ev.TARGET)
            with self.assertRaises(RuntimeError):
                svc.stripe_endpoint(svc.PAYMENT, stripe, ev.WEBHOOK)
        with patch.object(db, 'command', return_value=json.dumps([row, row])), self.assertRaises(RuntimeError):
            svc.stripe_endpoint(svc.PAYMENT, stripe, ev.TARGET)

    def test_compose_unsafe_extras(self):
        s = svc.Services.__new__(svc.Services)
        s.specs = {svc.PAYMENT: {'service': 'payment'}}
        s.refs = {svc.PAYMENT: C['images']['payment_image']}
        s.compose = lambda n: []
        s.overlay = lambda n, g: b''
        s.webnet = 'web-ingress'
        names = {k for k, (_, members) in svc.NETS.items() if svc.PAYMENT in members}
        doc = dict(
            services={
                'payment': dict(
                    image=s.refs[svc.PAYMENT],
                    networks=dict.fromkeys(names),
                    environment={'PAYMENT_MERCHANT_GENERATION': '2', 'PAYMENT_PLATFORM_GENERATION': '2'},
                    ports=[{'published': '3010'}],
                )
            },
            networks={n: {'name': n} for n in names},
        )
        for mutation in ('published', 'wrong-generation', 'missing-network'):
            data = copy.deepcopy(doc)
            if mutation == 'wrong-generation':
                data['services']['payment']['environment']['PAYMENT_MERCHANT_GENERATION'] = '3'
            if mutation == 'missing-network':
                data['services']['payment']['networks'].pop(svc.DB)
            with patch.object(db, 'command', return_value=json.dumps(data)), self.assertRaises(RuntimeError):
                s.render(svc.PAYMENT, {'merchant': 2, 'platform': 2})

    def test_retention_race(self):
        review = dict(
            images=[dict(image_id='a', action='eligible-after-revalidation')],
            repository='repo',
            current=['b'],
            rollback=['c'],
            accepted_runs=['x'],
        )
        remove = Mock()
        changed = dict(review, images=[dict(image_id='a', action='keep')])
        with self.assertRaises(RuntimeError):
            svc.retention.execute_plan(review, lambda: changed, remove, Mock())
        remove.assert_not_called()


if __name__ == '__main__':
    unittest.main()
