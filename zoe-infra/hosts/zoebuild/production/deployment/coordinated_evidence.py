"""Pinned inputs, operator observations and independently verified backup."""

import stat
import pwd
from coordinated_contracts import (
    CANDIDATE_EXPECTED,
    CONFIRMED_PLATFORM_WRITERS,
    RECEIPT_PATHS,
    REQUIRED_TRUE,
    REQUIRED_FALSE,
)
import io
import json
import os
from pathlib import Path
import re
import secrets
import tarfile
import tempfile
import time

import checks
import coordinated_database as db
import coordinated_host_review as host
import deploy
from coordinated_journal import digest, private
from deploy import require as need

REVISION = '43257ab4e83634aa64b54c17fed819cbf3ffa6aa'
PREP = deploy.BASE / 'v20e15r-final-preparation.r7_2we_r'
CA_PATH = Path(RECEIPT_PATHS['V20E13R']).parent / 'combined-ca.pem'
READY = deploy.BASE / 'v20e19a-readiness.yddc6xks'
RESTORE = deploy.BASE / 'v20e20r2-role-rehearsal.P452Saj4'
DUMP = '7b600085df1312f7208563dd3a3e863a28c37dbb66ebf835c527147861366b92'
ROLES = 'ed35aa89b7b16c96a5c742bd07016db9f8fa549ddb2343cbde3d7df204f6c09b'
CIPHER = 'c3bc769742b682612249402f8e393cb22e0e9c6da350e031bae8302916a5537f'
HEX = re.compile('[0-9a-f]{64}')
WEBHOOK = 'https://zoeskoul.com/api/stripe/webhook'


TARGET = 'https://payments.zoeskoul.com/webhooks/platform/stripe'


def unique(items):
    need(len(dict(items)) == len(items), 'DUPLICATE_JSON_KEY')
    return dict(items)


def protected_bytes(path, limit=4194304, protected=True, *, public_certificate=False):
    need(not public_certificate or (protected and path == CA_PATH), 'CERTIFICATE_SCOPE')
    need(path.is_absolute() and '..' not in path.parts, 'UNSAFE_PATH')
    trusted = {0, os.geteuid()}
    if not protected and os.geteuid() == 0:
        trusted.add(pwd.getpwnam('deploy').pw_uid)
    fd = os.open('/', os.O_DIRECTORY)
    try:
        for part in path.parts[1:-1]:
            child = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)
            os.close(fd)
            fd = child
            s = os.fstat(fd)
            need(
                s.st_uid in trusted
                and (
                    not s.st_mode & 0o022
                    or s.st_uid == 0
                    and s.st_mode & stat.S_ISVTX
                    or os.geteuid() != 0
                    and s.st_uid == 0
                ),
                'UNTRUSTED_DIRECTORY',
            )
        source = os.open(path.name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=fd)
        with os.fdopen(source, 'rb') as f:
            s = os.fstat(source)
            need(
                stat.S_ISREG(s.st_mode)
                and s.st_nlink == 1
                and 0 < s.st_size <= limit
                and (
                    s.st_uid == (0 if public_certificate else os.geteuid())
                    and stat.S_IMODE(s.st_mode) == (0o444 if public_certificate else 0o600)
                    if protected
                    else s.st_uid in trusted and not s.st_mode & 0o022
                ),
                'UNSAFE_INPUT',
            )
            data = f.read(s.st_size + 1)
            after = os.fstat(source)
            need(len(data) == s.st_size and s.st_ctime_ns == after.st_ctime_ns, 'INPUT_CHANGED')
            return data
    finally:
        os.close(fd)


def read(path):
    return json.loads(protected_bytes(path), object_pairs_hook=unique)


def checked(path, pin, protected=True):
    need(HEX.fullmatch(pin) and deploy.sha(protected_bytes(
        path, 1073741824, protected, public_certificate=protected and path == CA_PATH
    )) == pin, 'FILE_DRIFT')
    return pin


RECEIPT_FIELDS = {
    'V20E9': 'schema phase candidate candidate_sha256 host observed_at images accounts_production_origin_probe container_baseline available_bytes',
    'V20E11': 'schema phase revision candidate_receipt google_callback_operator_confirmed keycloak_callback_probe container_layout loaded_caddy_captured remaining',
    'V20E13R': 'phase revision source_receipt candidate_receipt webhook_strategy webhook_old_url webhook_target_url masyglink_endpoint_unchanged legacy_payment_cleanup_pending ca_sha256 network_memberships layout pending',
    'V20E14R3': 'revision phase source_render edge_source edge_source_sha256 services new_network blocked remaining',
    'V20E15R': 'schema phase revision cutover_plan source_render created_at templates backup_sha256 database_system_id ledger_sha256',
    'V20E16': 'revision source backup_sha256 encrypted_sha256 cipher',
    'V20E17': 'revision database_system_id ledger_sha256 backup_sha256 clone_system_id',
    'V20E18': 'revision database_system_id ledger_sha256 backup_sha256 clone_system_id candidate_image',
    'V20E19A': 'revision writer_inventory confirmed_platform_writers missing_expected_writers extra_platform_writers unclassified_targets other_matching_platform_stripe_secret_containers sessions prepared_transactions connect_capable_login_roles systemd_timers cron_file_names phase',
    'V20E20R2': 'revision database_system_id ledger_sha256 backup_sha256 clone_system_id candidate_image',
}


def validate(tag, doc):
    need(type(doc) is dict, 'RECEIPT_TYPE')
    need(
        set(doc) == set(RECEIPT_FIELDS[tag].split()) | set(REQUIRED_FALSE[tag]) | set(REQUIRED_TRUE.get(tag, [])),
        'RECEIPT_FIELDS_' + tag,
    )
    for key in ('remaining', 'pending'):
        if key in doc:
            need(
                type(doc[key]) is list and doc[key] and all(type(v) is str and v for v in doc[key]),
                'RECEIPT_REVIEW_ITEMS',
            )
    for flag in REQUIRED_FALSE[tag]:
        need(doc[flag] is False, 'RECEIPT_FALSE_' + tag)
    for flag in REQUIRED_TRUE.get(tag, []):
        need(doc[flag] is True, 'RECEIPT_TRUE_' + tag)
    if tag != 'V20E9':
        need(doc['revision'] == REVISION, 'RECEIPT_REVISION')
    if tag in ('V20E9', 'V20E11', 'V20E15R'):
        need(type(doc['schema']) is int and doc['schema'] == 1, 'RECEIPT_SCHEMA')
    phases = {
        'V20E9': 'images-verified',
        'V20E11': 'runtime-inputs-prepared',
        'V20E13R': 'inactive-compose-rendered',
        'V20E14R3': 'cutover-plan-only',
        'V20E15R': 'final-preparation-only',
        'V20E19A': 'readiness-review-only',
    }
    if tag in phases:
        need(doc['phase'] == phases[tag], 'RECEIPT_PHASE')
    if tag in ('V20E15R', 'V20E16', 'V20E17', 'V20E18', 'V20E20R2'):
        need(doc['backup_sha256'] == {'production.dump': DUMP, 'roles-no-passwords.sql': ROLES}, 'BACKUP_LINK')
        if tag != 'V20E16':
            need(
                doc['database_system_id'] == db.SYSTEM and doc['ledger_sha256'] == db.LEDGER, 'HISTORICAL_LEDGER'
            )
    if tag in ('V20E17', 'V20E18', 'V20E20R2'):
        need(
            re.fullmatch('[1-9][0-9]{15,19}', doc['clone_system_id']) and doc['clone_system_id'] != db.SYSTEM,
            'CLONE_IDENTITY',
        )
        if tag != 'V20E17':
            need(doc['candidate_image'] == CANDIDATE_EXPECTED['images']['app_image'], 'CLONE_IMAGE')
    if tag in ('V20E9', 'V20E15R'):
        from datetime import datetime, timezone

        stamp = datetime.fromisoformat(doc['observed_at' if tag == 'V20E9' else 'created_at'])
        need(stamp.tzinfo is not None and stamp <= datetime.now(timezone.utc), 'RECEIPT_TIME')
    if tag == 'V20E9':
        need(
            digest(doc['candidate']) == digest(CANDIDATE_EXPECTED)
            and doc['host'] == 'zile-digital'
            and doc['accounts_production_origin_probe'] == 'PASS'
            and HEX.fullmatch(doc['candidate_sha256'])
            and set(doc['images']) == set(CANDIDATE_EXPECTED['images'])
            and type(doc['available_bytes']) is int
            and doc['available_bytes'] > 0
            and doc['container_baseline'],
            'V20E9_SCOPE',
        )
        for key, pin in CANDIDATE_EXPECTED['images'].items():
            row = doc['images'][key]
            need(
                row['reference'] == pin
                and row['revision'] == REVISION
                and row['platform'] == 'linux/amd64'
                and type(row['size_bytes']) is int
                and row['size_bytes'] > 0
                and re.fullmatch('sha256:[0-9a-f]{64}', row['image_id']),
                'V20E9_IMAGE',
            )
        for name, row in doc['container_baseline'].items():
            need(
                name.startswith('/')
                and len(row) == 5
                and HEX.fullmatch(row[0])
                and re.fullmatch('sha256:[0-9a-f]{64}', row[1])
                and isinstance(row[2], str)
                and isinstance(row[3], str)
                and type(row[4]) is int,
                'BASELINE_FORMAT',
            )
    if tag in ('V20E11', 'V20E13R'):
        need(doc['candidate_receipt'] == RECEIPT_PATHS['V20E9'], 'CANDIDATE_RECEIPT_LINK')
    if tag == 'V20E11':
        need(
            doc['google_callback_operator_confirmed'] is True
            and doc['keycloak_callback_probe'] == 'PASS'
            and doc['loaded_caddy_captured'] is True
            and doc['container_layout'],
            'ACCOUNTS_REVIEW',
        )
    if tag == 'V20E13R':
        need(
            doc['source_receipt'] == RECEIPT_PATHS['V20E11']
            and doc['webhook_old_url'] == WEBHOOK
            and doc['webhook_target_url'] == TARGET
            and doc['masyglink_endpoint_unchanged'] is True
            and doc['legacy_payment_cleanup_pending'] is True
            and doc['network_memberships']
            and doc['layout']
            and doc['webhook_strategy']
            == 'update existing ZoeSkoul Stripe endpoint URL in place during coordinated cutover; no duplicate destination; verify signing secret and reconcile outstanding deliveries',
            'PAYMENT_RENDER',
        )
    if tag in ('V20E14R3', 'V20E15R'):
        need(doc['source_render'] == str(Path(RECEIPT_PATHS['V20E13R']).parent), 'RENDER_LINK')
    if tag == 'V20E14R3':
        need(
            doc['blocked'] == []
            and doc['new_network']['internal'] is True
            and doc['new_network']['members'] == ['edge-caddy', 'zoeskoul-web']
            and re.fullmatch('zoeskoul-[a-z0-9-]+', doc['new_network']['name']),
            'CUTOVER_NETWORK',
        )
    if tag == 'V20E15R':
        need(doc['cutover_plan'] == str(Path(RECEIPT_PATHS['V20E14R3']).parent), 'CUTOVER_LINK')
    if tag == 'V20E19A':
        need(
            doc['confirmed_platform_writers'] == CONFIRMED_PLATFORM_WRITERS
            and all(
                doc[k] == []
                for k in (
                    'missing_expected_writers',
                    'extra_platform_writers',
                    'unclassified_targets',
                    'other_matching_platform_stripe_secret_containers',
                )
            )
            and type(doc['prepared_transactions']) is int
            and doc['prepared_transactions'] == 0,
            'WRITER_REVIEW',
        )
        need(
            isinstance(doc['sessions'], list)
            and isinstance(doc['systemd_timers'], list)
            and all(isinstance(t, str) for t in doc['systemd_timers'])
            and isinstance(doc['cron_file_names'], dict)
            and all(type(v) is list and all(type(n) is str for n in v) for v in doc['cron_file_names'].values())
            and doc['connect_capable_login_roles'],
            'WRITER_SHAPE',
        )
        for session in doc['sessions']:
            need(
                type(session['count']) is int
                and session['count'] > 0
                and isinstance(session['containers'], list)
                and isinstance(session['usename'], str)
                and isinstance(session['backend_type'], str)
                and (session['state'] is None or isinstance(session['state'], str)),
                'SESSION_SHAPE',
            )
        seen = set()
        for item in doc['writer_inventory']:
            name = item['container']
            need(
                name not in seen
                and type(item['shares_exact_platform_stripe_secret']) is bool
                and all(
                    isinstance(item[k], list) for k in ('targets', 'provider_key_names', 'shared_db_networks')
                ),
                'WRITER_INVENTORY',
            )
            seen.add(name)
            need(
                not item['shares_exact_platform_stripe_secret'] or name in CONFIRMED_PLATFORM_WRITERS,
                'SHARED_PROVIDER_SECRET',
            )
            if name in CONFIRMED_PLATFORM_WRITERS:
                role = 'zoebuild_hosted_renewal' if 'hosted-renewal' in name else db.APP
                need(
                    any(t['platform_role'] == role and t['key'] == 'DATABASE_URL' for t in item['targets']),
                    'WRITER_LOGIN',
                )
            for row in item['targets']:
                need(
                    isinstance(row['key'], str)
                    and isinstance(row['classification'], str)
                    and 'unclassified' not in row['classification']
                    and 'other_endpoint_candidates' in row
                    and (row['platform_role'] is None or isinstance(row['platform_role'], str)),
                    'TARGET_SCOPE',
                )
        need(set(CONFIRMED_PLATFORM_WRITERS) <= seen, 'WRITER_MISSING')


def local_backup(directory):
    private(directory, True)
    receipt = read(directory / 'receipt.json')
    validate('V20E16', receipt)
    report = read(directory / 'writer-target-review.json')
    need(
        receipt['source'] == str(PREP)
        and receipt['cipher'] == 'AES-256-CBC/PBKDF2-SHA256/600000'
        and receipt['encrypted_sha256'] == CIPHER
        and report['database_system_id'] == db.SYSTEM
        and report['revision'] == REVISION
        and report['backup_sha256'] == receipt['backup_sha256']
        and report['writer_drain_verified'] is False
        and isinstance(report['sessions'], list)
        and sorted(
            r['container']
            for r in report['containers']
            if any(t['target'] == 'platform' for t in r['db_targets'])
        )
        == CONFIRMED_PLATFORM_WRITERS,
        'V20E16_RECEIPT',
    )
    checked(directory / 'production-backup.tar.enc', CIPHER)
    return {
        p.name: deploy.sha(protected_bytes(p))
        for p in (directory / 'receipt.json', directory / 'writer-target-review.json')
    }


def payment_template(prep, names, config):
    need(set(prep['templates']) == set(names) | {'payment_generations'}, 'TEMPLATE_SCOPE')
    path = PREP / 'payment.generations.PENDING.override.yml'
    t = prep['templates']['payment_generations']
    need(t == {'path': str(path), 'sha256': t.get('sha256'),
               'service': config['services']['zoeskoul-payment']['service'], 'requires_generations': True}
         and t['service'] == 'payment', 'PAYMENT_TEMPLATE_IDENTITY')
    return {str(path): checked(path, t['sha256'])}


def historical(config, manifest):
    docs, pins = {}, {}
    for tag, value in RECEIPT_PATHS.items():
        if tag == 'V20E16':
            continue
        path = Path(value)
        private(path.parent, True)
        raw = protected_bytes(path)
        pins[value] = deploy.sha(raw)
        docs[tag] = json.loads(raw, object_pairs_hook=unique)
        validate(tag, docs[tag])
    v9, v13, plan, prep = [docs[k] for k in ('V20E9', 'V20E13R', 'V20E14R3', 'V20E15R')]
    need(
        v9['candidate_sha256'] == manifest['artifact_sha256'] and manifest['candidate'] == v9['candidate'],
        'ORIGINAL_ARTIFACT',
    )
    need(len({docs[k]['clone_system_id'] for k in ('V20E17', 'V20E18', 'V20E20R2')}) == 3, 'CLONE_REUSE')
    render = Path(prep['source_render'])
    need(config['ca'] == str(render / 'combined-ca.pem'), 'CA_PATH')
    pins[str(render / 'combined-ca.pem')] = checked(render / 'combined-ca.pem', v13['ca_sha256'])
    for name, pin in prep['backup_sha256'].items():
        checked(PREP / name, pin)
    folder = Path(prep['cutover_plan'])
    names = {*host.REQUIRED[:5], host.REQUIRED[6], 'edge-caddy'}
    need(set(plan['services']) == names, 'TEMPLATE_SCOPE')
    pins.update(payment_template(prep, names, config))
    for name, s in plan['services'].items():
        t = prep['templates'][name]
        path = PREP / (name + '.PENDING.override.yml')
        need(
            t['path'] == str(path)
            and t['service'] == s['service'] == config['services'][name]['service']
            and t['requires_generations'] is (name in (host.WEB, host.APP))
            and isinstance(s['compose_command'], list)
            and s['compose_file_sha256'],
            'TEMPLATE_IDENTITY',
        )
        pins[str(path)] = checked(path, t['sha256'])
        for file, pin in s['compose_file_sha256'].items():
            need(config['dependencies'].get(file, config['files'].get(file)) == pin, 'COMPOSE_HASH_LINK')
            checked(Path(file), pin, False)
        for suffix in ('baseline.private.json', 'changes.PENDING.private.json'):
            p = folder / (name + '.' + suffix)
            doc = read(p)
            pins[str(p)] = deploy.sha(protected_bytes(p))
            if suffix.startswith('changes'):
                need(
                    doc['service'] == s['service']
                    and doc['generations_assigned'] is False
                    and doc['activation_authorized'] is False
                    and {'changes', 'network_replacement', 'external_network_definitions'} <= doc.keys(),
                    'CHANGE_SCOPE',
                )
            else:
                need(isinstance(doc, dict) and doc, 'BASELINE_COMPOSE')
    p = folder / 'edge.before.loaded.private.json'
    pins[str(p)] = deploy.sha(protected_bytes(p))
    return docs, pins


CHECKS = {
    'review': (
        'accounts_callbacks',
        'provider_registration',
        'relay_allowlist',
        'private_tls',
        'egress_denied',
        'external_callers',
        'infra_jobs',
        'job_dependencies',
        'renewal_compatible',
        'gateway_preserved',
        'recovery_strategy',
        'credential_provisioning',
        'route_scope',
        'pending_operations',
        'backup_review',
    ),
    'drain': (
        'external_fenced',
        'infra_fenced',
        'requests_drained',
        'provider_calls_drained',
        'leases_drained',
        'replicas_drained',
        'queues_drained',
        'renewal_restricted',
        'hosted_delivery',
    ),
    'assign': ('external_fenced', 'infra_fenced', 'provider_calls_drained', 'leases_drained', 'queues_drained'),
    'accept': (
        'accounts_login',
        'web_exchange',
        'zoebuild_session',
        'global_logout',
        'provider_acceptance',
        'negative_origin',
        'private_tls',
        'relay_allowlist',
        'egress_denied',
        'hosted_delivery',
        'no_legacy_writers',
        'target_signature_verified',
        'old_retries_accounted',
        'external_fenced',
        'infra_fenced',
    ),
    'smoke': (
        'accounts_login',
        'global_logout',
        'web',
        'zoebuild',
        'hosted_delivery',
        'gateway_preserved',
        'schedules_restored',
        'deliveries_reconciled',
        'external_restored',
        'infra_restored',
    ),
    'abort': ('no_uncertain_effect', 'legacy_healthy', 'external_restored', 'infra_restored'),
    'recover': ('prior_process_inactive', 'effects_reconciled', 'fence_reviewed', 'jobs_reviewed'),
}


def gate(directory, stage, binding, stripe, since=0):
    path = directory / (stage + '.json')
    evidence = read(path)
    need(
        evidence['binding'] == binding
        and evidence['stage'] == stage
        and evidence['revision'] == REVISION
        and type(evidence['timestamp']) is int
        and since <= evidence['timestamp'] <= time.time() <= evidence['timestamp'] + 900,
        'STALE_REVIEW',
    )
    need(all(evidence['checks'].get(k) is True for k in CHECKS[stage]), 'INCOMPLETE_REVIEW')
    need(evidence['artifacts'], 'MISSING_REVIEW_ARTIFACTS')
    for name, pin in evidence['artifacts'].items():
        need(re.fullmatch(r'[A-Za-z0-9_-]+[.]evidence', name), 'ARTIFACT_PATH')
        checked(directory / name, pin)
    # Exact event/provider IDs remain only in private evidence. Never submit
    # or retry an event here. Preserve the original Stripe endpoint ID.
    s = evidence['stripe']
    target = TARGET if stage in ('accept', 'smoke') else WEBHOOK
    if stage == 'recover':
        target = s['url']
    need(
        stripe['url'] == WEBHOOK
        and re.fullmatch('we_[A-Za-z0-9]+', stripe['id'])
        and stripe['events']
        and len(set(stripe['events'])) == len(stripe['events'])
        and s['url'] == target
        and s['url'] in (TARGET, WEBHOOK)
        and all(s[k] == stripe[k] for k in ('id', 'events'))
        and all(
            s[k] is True
            for k in (
                'live',
                'enabled',
                'in_place_approved',
                'secret_continuity',
                'single_delivery_route',
                'retry_enabled',
                'delivery_reviewed',
                'masyglink_unchanged',
            )
        )
        and s['unresolved'] == []
        and evidence['uncertain'] == [],
        'WEBHOOK_RECONCILIATION',
    )
    need(
        isinstance(evidence['outcomes'], list)
        and isinstance(s['retry_ids'], list)
        and all(re.fullmatch('evt_[A-Za-z0-9]+', i) for i in s['retry_ids'])
        and (stage != 'smoke' or not s['retry_ids']),
        'RETRY_BACKLOG',
    )
    ids = set()
    for row in evidence['outcomes']:
        key = (row['account'], row['id'])
        need(
            all(re.fullmatch('[A-Za-z0-9_-]{3,255}', v) for v in key)
            and key not in ids
            and row['provider'] == row['local']
            and row['local'] in ('succeeded', 'failed', 'canceled')
            and row['verified'] is True,
            'PROVIDER_OUTCOME',
        )
        ids.add(key)
    return digest(evidence)


MEMBERS = ('production.dump', 'roles-no-passwords.sql')


def confirmation(metadata):
    return digest(
        {
            'challenge': metadata['challenge'],
            'sha256': metadata['sha256'],
            'plan': metadata['plan'],
            'financial': metadata['financial'],
        }
    )


def backup(directory, plan, recipient, financial):
    need(re.fullmatch('age1[a-z0-9]{58}', recipient), 'AGE_RECIPIENT')
    destination = directory / 'backup'
    # Publish both files in one durable rename. Unfinished temporary
    # directories are never reused or treated as confirmed backups.
    tmp = Path(tempfile.mkdtemp(dir=directory))
    prefix = checks.D + ['exec', '-u', 'postgres', host.PG]
    data = [
        db.command(prefix + ['pg_dump', '-w', '-Fc', '-d', 'zoeskoul'], timeout=900),
        db.command(prefix + ['pg_dumpall', '-w', '--roles-only', '--no-role-passwords'], timeout=120),
    ]
    need(data[0].startswith(b'PGDMP') and b'zoeskoul_app' in data[1], 'BACKUP_EMPTY')
    db.command(checks.D + ['exec', '-i', '-u', 'postgres', host.PG, 'pg_restore', '--list'], data[0], 300)
    metadata = dict(
        plan=plan,
        financial=financial,
        challenge=secrets.token_hex(32),
        sha256={n: deploy.sha(v) for n, v in zip(MEMBERS, data)},
    )
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode='w') as archive:
        for name, value in zip((*MEMBERS, 'metadata.json'), [*data, json.dumps(metadata).encode()]):
            info = tarfile.TarInfo(name)
            info.mode, info.size = 0o600, len(value)
            archive.addfile(info, io.BytesIO(value))
    encrypted = db.command(['age', '-r', recipient], buf.getvalue(), 300)
    need(encrypted.startswith(b'age-encryption.org/v1'), 'BACKUP_ENCRYPTION')
    with (tmp / 'snapshot.age').open('xb') as f:
        os.fchmod(f.fileno(), 0o600)
        f.write(encrypted)
        f.flush()
        os.fsync(f.fileno())
    deploy.atomic(
        tmp / 'proof.json',
        dict(
            plan=plan,
            financial=financial,
            hashes=metadata['sha256'],
            cipher=deploy.sha(encrypted),
            confirmation=confirmation(metadata),
        ),
    )
    os.rename(tmp, destination)
    fd = os.open(directory, os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def verify_offhost(path, identity, plan, expected):
    private(path.parent, True)
    checked(path, expected)
    private(identity)
    encrypted = protected_bytes(path, 1073741824)
    need(deploy.sha(encrypted) == expected, 'CIPHER_CHANGED')
    raw = db.command(['age', '--decrypt', '-i', str(identity)], encrypted, timeout=300)
    with tarfile.open(fileobj=io.BytesIO(raw), mode='r:') as archive:
        need(
            archive.getnames() == [*MEMBERS, 'metadata.json'] and all(m.isfile() for m in archive),
            'BACKUP_CONTENTS',
        )
        meta = json.load(archive.extractfile('metadata.json'))
        need(
            meta['plan'] == plan
            and meta['sha256'] == {n: deploy.sha(archive.extractfile(n).read()) for n in MEMBERS},
            'BACKUP_DIGEST',
        )
    return confirmation(meta)
