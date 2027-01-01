"""Explicit per-service Compose scope. The shared public edge is never recreated."""

import json
from pathlib import Path
import re
import time
from urllib.parse import urlsplit

import checks
import coordinated_database as db
import coordinated_host_review as review
import cutover_operations as ops
import deploy

try:
    import image_retention as retention
except ModuleNotFoundError:
    import sys

    sys.path.insert(0, str(deploy.retention_source().parent))
    import image_retention as retention
from coordinated_evidence import REVISION, PREP, protected_bytes, read
from coordinated_journal import digest
from deploy import require as need

WEB, APP, WORKER, AUTH, SIGNER, RENEWAL, SOCIAL, PG, EDGE, _, REDIS = review.REQUIRED
ACCOUNTS, PAYMENT = 'zoeskoul-accounts', 'zoeskoul-payment'
PRIVATE, RELAY = 'zoeskoul-payment-payment-private-edge-1', 'zoeskoul-stripe-relay'
ADOPTED = (RELAY, PRIVATE)
AUXILIARY_REFS = {
    RELAY: 'ghcr.io/jhector1/zoeskoul-payment@sha256:92b39ac60736864f91b4d0c2df30c9b6933799dd54633e2dceb651c2a860413b',
    PRIVATE: 'caddy@sha256:844f60b64e4724a5aa8245e019dace0d3f199f7433ce6c57676cb30a920dbad9',
}
AUXILIARY_IDENTITIES = {
    RELAY: ('zoeskoul-stripe-egress', 'relay', '/var/lib/zoebuild-deploy/v20e3-stripe-relay', 'compose.json'),
    PRIVATE: ('zoeskoul-payment', 'payment-private-edge', '/var/lib/zoebuild-deploy/v20d7-private-edge', 'edge.capability.compose.json'),
}
OLD = (SOCIAL, WEB, APP, WORKER, AUTH, SIGNER)
NEW = (PAYMENT, ACCOUNTS)
ORDER = (*ADOPTED, *NEW, AUTH, SIGNER, WORKER, APP, WEB, SOCIAL)
KEYS = {
    WEB: 'web_image',
    SOCIAL: 'web_image',
    APP: 'app_image',
    WORKER: 'app_image',
    AUTH: 'app_image',
    SIGNER: 'signer_image',
    ACCOUNTS: 'accounts_image',
    PAYMENT: 'payment_image',
}
CLIENTS = (SOCIAL, WEB, APP, WORKER, AUTH, RENEWAL)
CALLERS = (WEB, APP)
DB = 'zoeskoul_db_private'
HANDOFF = 'zoeskoul-build-handoff-private'
ORIGIN = 'https://payment-internal.zoeskoul.com:8443'
CHANNEL = 'zoeskoul-payment-clients-private'
ALIAS = 'zoeskoul-payment-auth-private'
PAYNET = 'zoeskoul-payment-private'
STRIPE = 'zoeskoul-stripe-relay-private'
NETS = {
    'zoeskoul-accounts-ingress-private': (True, {ACCOUNTS, EDGE}),
    'zoeskoul-accounts-egress': (False, {ACCOUNTS}),
    PAYNET: (True, {PAYMENT, PRIVATE, EDGE}),
    CHANNEL: (True, {PRIVATE, *CALLERS}),
    ALIAS: (True, {PAYMENT, EDGE}),
    STRIPE: (True, {PAYMENT, RELAY}),
    'zoeskoul-stripe-relay-outbound': (False, {RELAY}),
    DB: (True, {PG, *CLIENTS, PAYMENT, ACCOUNTS}),
    HANDOFF: (True, {REDIS, WEB, PAYMENT, ACCOUNTS}),
}
EDGE_NETS = tuple(n for n, (_, members) in NETS.items() if EDGE in members)


def persist(path, data):
    import os
    import tempfile

    if not os.path.lexists(path):
        fd, tmp = tempfile.mkstemp(dir=path.parent)
        with os.fdopen(fd, 'wb') as f:
            f.write(data)
            f.flush()
            os.fsync(fd)
        os.replace(tmp, path)
        fd = os.open(path.parent, os.O_DIRECTORY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)
    need(protected_bytes(path) == data, 'PERSISTED_OVERLAY_DRIFT')


def rows():
    return {r['Name'].lstrip('/'): r for r in review.containers()}


def networks(live, inventory):
    for name, (internal, members) in NETS.items():
        net = inventory[name]
        need(
            net['driver'] == 'bridge'
            and net['internal'] is internal
            and set(net['members'])
            == {
                n
                for n in members
                if n in live
                and live[n]['State']['Running']
                and (n != EDGE or name in live[n]['NetworkSettings']['Networks'])
            },
            'NETWORK_DRIFT',
        )
    need(CHANNEL not in live[EDGE]['NetworkSettings']['Networks'], 'PUBLIC_EDGE_PRIVATE_ACCESS')
    return {name: inventory[name]['id'] for name in NETS}


def healthy(row):
    state = row['State']
    return (
        state['Running']
        and not state['Restarting']
        and not state['OOMKilled']
        and state.get('Health', {}).get('Status', 'healthy') == 'healthy'
    )


# Only the already-reviewed WireGuard transport bindings are allowed. No
# wildcard, loopback fallback, extra port, or new publishing is permitted.
PRIVATE_TRANSPORT = {AUTH: (33004, '33004'), SIGNER: (8090, '33005')}
PRIVATE_ADDRESS = '10.203.1.1'
PRIVATE_INTERFACE = 'wg-zoebuild'


def expected_ports(name):
    if name not in PRIVATE_TRANSPORT:
        return []
    target, published = PRIVATE_TRANSPORT[name]
    return [dict(host_ip=PRIVATE_ADDRESS, mode='ingress', protocol='tcp',
                 published=published, target=target)]


def expected_bindings(name):
    if name not in PRIVATE_TRANSPORT:
        return {}
    target, published = PRIVATE_TRANSPORT[name]
    return {str(target) + '/tcp': [{'HostIp': PRIVATE_ADDRESS, 'HostPort': published}]}


def live_ports_match(name, row):
    expected = expected_bindings(name)
    configured = row['HostConfig'].get('PortBindings') or {}
    observed = {k: v for k, v in (row['NetworkSettings'].get('Ports') or {}).items() if v}
    return configured == expected and observed == expected


def check_private_interface(name):
    if name not in PRIVATE_TRANSPORT:
        return
    links = json.loads(db.command(['ip', '-j', '-d', 'address', 'show', 'dev', PRIVATE_INTERFACE]))
    need(len(links) == 1 and links[0]['ifname'] == PRIVATE_INTERFACE
         and links[0].get('linkinfo', {}).get('info_kind') == 'wireguard'
         and any(a.get('family') == 'inet' and a.get('local') == PRIVATE_ADDRESS
                 for a in links[0].get('addr_info', [])), 'PRIVATE_TRANSPORT_INTERFACE')


def forbidden_provider_keys(name, env):
    if name == PAYMENT:
        return []
    keys = ['LEARNOIR_STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET',
            'PAYMENT_KEY_WORKER', 'PAYMENT_KEY_COMMERCE']
    if name != APP:
        keys.append('PAYMENT_KEY_ZOEBUILD')
    if name != WEB:
        keys.append('PAYMENT_KEY_WEB')
    return sorted(k for k in keys if env.get(k))


def check_env(envs, urls, source):
    pay = envs[PAYMENT]
    for n in (WEB, APP, WORKER, AUTH, SOCIAL, ACCOUNTS):
        u = urlsplit(envs[n]['DATABASE_URL'])
        need((u.username, u.hostname, u.path) == (db.APP, PG, '/zoeskoul') and u.password, 'PRODUCT_LOGIN')
    for name in (ACCOUNTS, WEB, PAYMENT):
        e = envs[name]
        need(
            e['ZOESKOUL_ACCOUNTS_CENTRAL_PROD'] == 'true'
            and all(e.get('ZOESKOUL_ACCOUNTS_CENTRAL_' + k, 'false') == 'false' for k in ('DEV', 'STAGING'))
            and e['ZOESKOUL_ACCOUNTS_ORIGIN'] == 'https://accounts.zoeskoul.com',
            'CENTRAL_MODE',
        )
    need(
        all(
            envs[ACCOUNTS].get(k)
            for k in (
                'KEYCLOAK_CLIENT_ID',
                'KEYCLOAK_CLIENT_SECRET',
                'KEYCLOAK_ISSUER',
                'ZOESKOUL_GOOGLE_CLIENT_ID',
                'ZOESKOUL_GOOGLE_CLIENT_SECRET',
            )
        ),
        'PROVIDER_CREDENTIALS',
    )
    for name in (ACCOUNTS, WEB):
        e = envs[name]
        origin = 'https://accounts.zoeskoul.com' if name == ACCOUNTS else 'https://zoeskoul.com'
        need(
            e['AUTH_URL'] == origin
            and e.get('NEXTAUTH_URL', origin) == origin
            and e['ZOESKOUL_ACCOUNTS_WEBSITE_ORIGIN'] == 'https://zoeskoul.com'
            and len(e.get('AUTH_SECRET') or e.get('NEXTAUTH_SECRET', '')) >= 32,
            'AUTH_ORIGINS',
        )
        need(
            e.get('ZOESKOUL_ACCOUNTS_ENTRY_ENABLED') == 'true'
            and e.get('ZOESKOUL_ACCOUNTS_LEGACY_SESSION_POLICY') == 'reauthenticate',
            'ACCOUNTS_SECRET',
        )
    need(
        pay['PAYMENT_PUBLIC_ORIGIN'] == 'https://payments.zoeskoul.com'
        and pay.get('APP_ORIGIN') == 'https://zoeskoul.com'
        and pay['NEXT_PUBLIC_WEBSITE_ORIGIN'] == 'https://zoeskoul.com'
        and pay['NEXT_PUBLIC_ZOEBUILD_ORIGIN'] == 'https://build.zoeskoul.com',
        'PAYMENT_ORIGINS',
    )
    need(
        pay['DATABASE_URL'] == urls[db.RUNTIME]
        and pay['PAYMENT_RUNTIME'] == 'canonical'
        and pay['ZOEBUILD_APP_DB_PLATFORM_SYSTEM_ID'] == db.SYSTEM
        and pay['PAYMENT_RUN_WORKER'] == '0'
        and not pay.get('PAYMENT_DELEGATION')
        and not pay.get('PAYMENT_STORE_DELEGATION')
        and not any(pay.get('PAYMENT_' + k + '_MODE') for k in ('NATCASH', 'MONCASH', 'SQUARE', 'STRIPE')),
        'PAYMENT_RUNTIME',
    )
    need(
        pay['LEARNOIR_STRIPE_SECRET_KEY'].startswith('sk_live_')
        and pay['STRIPE_WEBHOOK_SECRET'].startswith('whsec_')
        and all(pay[k] == source[k] for k in ('LEARNOIR_STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET')),
        'STRIPE_CONTINUITY',
    )
    for n in (WEB, APP, PAYMENT):
        e = envs[n]
        need(
            e['PAYMENT_ENVIRONMENT'] == 'live'
            and e['PAYMENT_DATABASE'] == 'zoeskoul'
            and e['PAYMENT_DB_SYSTEM_ID'] == db.SYSTEM
            and e['PAYMENT_INTERNAL_ORIGIN'] == ORIGIN
            and e['NODE_EXTRA_CA_CERTS'] == '/run/zoe-payment/combined-ca.pem'
            and e.get('PAYMENT_DELEGATION', '') in ('', 'fenced')
            and e.get('PAYMENT_STORE_DELEGATION', '') in ('', 'fenced'),
            'CALLER_CONFIG',
        )
    for n, k in ((WEB, 'PAYMENT_KEY_WEB'), (APP, 'PAYMENT_KEY_ZOEBUILD')):
        need(re.fullmatch('[a-fA-F0-9]{64}', pay[k]) and envs[n][k] == pay[k], 'CALLER_KEY')
    need(pay['PAYMENT_KEY_WEB'] != pay['PAYMENT_KEY_ZOEBUILD'], 'KEY_REUSE')
    for n, e in envs.items():
        need(not forbidden_provider_keys(n, e), 'OLD_PROVIDER_ACCESS')


def inventory_check(live, allowed):
    # Include stopped replicas and independent databases. Unknown platform
    # credentials or additional platform network members fail admission.
    legacy_keys = {
        review.env_map(live[n]).get(k)
        for n in (WEB, PAYMENT)
        if n in live
        for k in ('LEARNOIR_STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET')
    } - {None, ''}
    for name, row in live.items():
        env = review.env_map(row)
        if name not in allowed:
            need(not legacy_keys.intersection(env.values()), 'UNKNOWN_SHARED_CREDENTIAL')
        urls = [urlsplit(v) for k, v in env.items() if 'DATABASE_URL' in k and v.startswith('postgres')]
        platform = [
            u
            for u in urls
            if u.hostname == PG or u.path == '/zoeskoul' or u.username in (db.APP, db.RUNTIME, db.OPERATOR)
        ]
        connected = DB in row['NetworkSettings']['Networks']
        if name in allowed:
            expected = 'zoebuild_hosted_renewal' if name == RENEWAL else db.RUNTIME if name == PAYMENT else db.APP
            need(
                len(platform) == 1
                and platform[0].username == expected
                and platform[0].path == '/zoeskoul'
                and platform[0].hostname == PG
                and connected,
                'CLIENT_TARGET',
            )
        else:
            need(
                not platform and (not connected or name == PG) and not env.get('LEARNOIR_STRIPE_SECRET_KEY'),
                'UNEXPECTED_WRITER',
            )
    need(set(allowed) <= live.keys(), 'MISSING_CLIENT')


def generation_overlay(svc, generations):
    need(
        set(generations) == set(db.DOMAINS) and all(type(v) is int and v > 0 for v in generations.values()),
        'OBSERVED_GENERATIONS',
    )
    return {
        'services': {
            svc: {'environment': {'PAYMENT_' + d.upper() + '_GENERATION': str(g) for d, g in generations.items()}}
        }
    }


class Services:
    def __init__(self, cfg, images, urls, directory):
        self.cfg, self.urls, self.directory = cfg, urls, directory
        self.specs = cfg['services']
        self.webnet = cfg['web_network']
        need(self.webnet not in NETS and re.fullmatch('zoeskoul-[a-z0-9-]+', self.webnet), 'WEB_NETWORK_NAME')
        need(set(self.specs) == set(ORDER) | {EDGE}, 'SERVICE_SCOPE')
        self.refs = {n: images[k] for n, k in KEYS.items()}
        for n in (RELAY, PRIVATE):
            ref = cfg['auxiliary'][n]
            need(ref == AUXILIARY_REFS[n], 'AUXILIARY_PIN')
            project, service, work, file = AUXILIARY_IDENTITIES[n]
            spec = self.specs[n]
            need((spec['project'], spec['service'], spec['working_directory'], spec['compose_files'])
                 == (project, service, work, [str(Path(work) / file)]), 'AUXILIARY_SOURCE')
            self.refs[n] = ref
        identities = set()
        for n, s in self.specs.items():
            need(
                s['compose_files']
                and set(s['compose_files']) <= cfg['files'].keys() | cfg['dependencies'].keys()
                and s['env_file'] in cfg['files']
                and (s['project'], s['service']) not in identities,
                'COMPOSE_INPUTS',
            )
            identities.add((s['project'], s['service']))

    def compose(self, n):
        s = self.specs[n]
        return ops.compose_command(checks, s) + ['--env-file', s['env_file'], '--profile', '*']

    def overlay(self, n, gens):
        if n in (*ADOPTED, ACCOUNTS):
            return b''
        path = PREP / ('payment.generations.PENDING.override.yml' if n == PAYMENT else n + '.PENDING.override.yml')
        raw = protected_bytes(path)
        if n in (*CALLERS, PAYMENT):
            generation_overlay(self.specs[n]['service'], gens)  # validate exact domains and positive ints
            for domain in db.DOMAINS:
                marker = self.cfg['markers'][domain]
                need(marker == 'V20_' + domain.upper() + '_GENERATION', 'GENERATION_MARKER')
                token = ('${' + marker + ':?operator must select live generation after drain}').encode()
                need(raw.count(token) == 1, 'GENERATION_MARKER')
                raw = raw.replace(token, str(gens[domain]).encode())
            need(not any(v.encode() in raw for v in self.cfg['markers'].values()), 'UNRESOLVED_GENERATION')
        return raw

    def render(self, n, generations):
        s = self.specs[n]
        cmd = self.compose(n)
        data = self.overlay(n, generations)
        if data:
            cmd += ['-f', '-']
        doc = json.loads(db.command(cmd + ['config', '--format', 'json'], data))
        service = doc['services'][s['service']]
        nets = {doc['networks'][k]['name']: v or {} for k, v in service['networks'].items()}
        need(
            set(nets) & NETS.keys() == {key for key, (_, members) in NETS.items() if n in members},
            'COMPOSE_NETWORK_SCOPE',
        )
        need(
            (self.webnet in nets) == (n in (EDGE, WEB)) and (n != WEB or 'public' not in nets),
            'WEB_INGRESS_NETWORK',
        )
        if n in (*CALLERS, PAYMENT):
            need(
                all(
                    service['environment']['PAYMENT_' + d.upper() + '_GENERATION'] == str(generations[d])
                    for d in db.DOMAINS
                ),
                'RENDER_GENERATIONS',
            )
        if n == EDGE:
            need('zoeskoul.com' in nets[ALIAS]['aliases'], 'EDGE_ALIAS')
            return service, nets
        need(
            service['image'] == self.refs[n]
            and not service.get('privileged')
            and (service.get('ports') or []) == expected_ports(n)
            and not service.get('network_mode')
            and not service.get('build')
            and service.get('container_name', n) == n
            and 'docker.sock' not in json.dumps(service.get('volumes', [])),
            'UNSAFE_COMPOSE',
        )
        if n not in (PRIVATE, RELAY, SOCIAL):
            need(
                service.get('healthcheck', {}).get('test') and not service['healthcheck'].get('disable'),
                'MISSING_HEALTHCHECK',
            )
        if n in (*NEW, *ADOPTED):
            need(set(nets) <= NETS.keys(), 'EXTRA_NETWORK')
        if n == PRIVATE:
            need('payment-internal.zoeskoul.com' in nets[CHANNEL]['aliases'], 'PRIVATE_ALIAS')
        if n == PAYMENT:
            need(
                service['extra_hosts'] == ['api.stripe.com:' + self.cfg['relay_ip']]
                or service['extra_hosts'] == ['api.stripe.com=' + self.cfg['relay_ip']],
                'STRIPE_DNS',
            )
        if n in (*CALLERS, PAYMENT):
            need(
                any(
                    v['target'] == '/run/zoe-payment/combined-ca.pem'
                    and v.get('read_only')
                    and v['source'] == self.cfg['ca']
                    and v['source'] in self.cfg['files']
                    for v in service['volumes']
                ),
                'CA_MOUNT',
            )
        return service, nets

    def preflight(self, live):
        need(
            set((*review.REQUIRED, *ADOPTED)) <= live.keys()
            and all(healthy(live[n]) for n in (*review.REQUIRED, *ADOPTED))
            and not set(NEW) & live.keys(),
            'BASELINE_HEALTH',
        )
        inventory_check(live, CLIENTS)
        rendered, envs, rollback, images = {}, {}, {}, {}
        for n in (*ORDER, EDGE):
            svc, nets = self.render(n, {d: g for d, g, _ in db.TRANSITIONS})
            rendered[n] = digest([svc, nets])
            if n not in (*NEW, *ADOPTED):
                row = live[n]
                need(
                    ops.service_labels(row, self.specs[n])
                    and (set(row['NetworkSettings']['Networks']) - ({'public'} if n == WEB else set()))
                    | (
                        {CHANNEL, self.webnet}
                        if n == WEB
                        else {CHANNEL} if n == APP else {*EDGE_NETS, self.webnet} if n == EDGE else set()
                    )
                    == set(nets),
                    'COMPOSE_BASELINE_DRIFT',
                )
                if n == EDGE:
                    self.check_edge_merge(svc, nets)
                    continue
                if n in PRIVATE_TRANSPORT:
                    need(live_ports_match(n, row), 'BASELINE_PORT_DRIFT')
                    check_private_interface(n)
                old = checks.inspect(checks.D, 'image', row['Image'])
                pins = [i for i in old['RepoDigests'] if retention.repo_of(i) == retention.repo_of(self.refs[n])]
                need(len(pins) == 1 and old['Id'] == row['Image'], 'ROLLBACK_IMAGE')
                retention.registry_digest_proof(checks.D, pins[0])
                rollback[n] = pins[0]
            envs[n] = svc.get('environment', {})
            ref = self.refs[n]
            image = checks.inspect(checks.D, 'image', ref)
            need(
                ref in image['RepoDigests']
                and image['Os'] == 'linux'
                and image['Architecture'] == 'amd64'
                and (n not in KEYS or image['Config']['Labels']['org.opencontainers.image.revision'] == REVISION),
                'IMAGE_DRIFT',
            )
            if n in KEYS:
                retention.registry_digest_proof(checks.D, ref)
            images[n] = image['Id']
            if n in ADOPTED:
                self.verify_adopted(n, live[n], svc, nets, image['Id'])
        check_env(envs, self.urls, review.env_map(live[WEB]))
        return dict(rendered=rendered, rollback=rollback, images=images,
                    adopted={n: live[n]['Id'] for n in ADOPTED})

    def edge_path(self):
        base = Path('/opt/edge-proxy/docker-compose.yml')
        need(
            self.specs[EDGE]['compose_files'] == [str(base)]
            and self.specs[EDGE]['working_directory'] == str(base.parent),
            'EDGE_COMPOSE_SOURCE',
        )
        return base.with_name('docker-compose.override.yml')

    def edge_baseline(self):
        path = Path(self.cfg['edge']['compose_baseline'])
        need(str(path) in self.cfg['files'] and path != self.edge_path(), 'EDGE_OVERRIDE_BASELINE')
        need(str(self.edge_path()) not in self.cfg['files'] and str(self.edge_path()) not in self.cfg['dependencies'],
             'MUTABLE_EDGE_OVERRIDE_PIN')
        return path

    def check_edge_merge(self, svc, nets):
        baseline = json.loads(db.command(self.compose(EDGE) + ['-f', str(self.edge_baseline()), 'config', '--format', 'json']))
        original = baseline['services'][self.specs[EDGE]['service']]
        need(set(baseline['services']) == {self.specs[EDGE]['service']}, 'EDGE_OTHER_SERVICES')
        need({k: v for k, v in original.items() if k != 'networks'} ==
             {k: v for k, v in svc.items() if k != 'networks'}, 'EDGE_COMPOSE_UNRELATED_CHANGE')
        old_nets = {baseline['networks'][k]['name']: v or {} for k, v in original['networks'].items()}
        planned = json.loads(db.command(self.compose(EDGE) + ['-f', '-', 'config', '--format', 'json'], self.overlay(EDGE, {})))
        need(set(planned['services']) == set(baseline['services'])
             and {k: v for k, v in planned.items() if k not in ('services', 'networks')}
             == {k: v for k, v in baseline.items() if k not in ('services', 'networks')}, 'EDGE_COMPOSE_SCOPE')
        old_defs = {v['name']: v for v in baseline['networks'].values()}
        new_defs = {v['name']: v for v in planned['networks'].values()}
        need(all(new_defs.get(k) == v for k, v in old_defs.items()), 'EDGE_NETWORK_DEFINITION_DRIFT')
        need(set(old_nets) == {'public', 'zoebuild-editor-ingress'}
             and all(nets.get(k) == v for k, v in old_nets.items()), 'EDGE_EXISTING_NETWORK_DRIFT')

    def edge_installed(self):
        path = self.edge_path()
        current = protected_bytes(path, protected=False)
        if current == self.overlay(EDGE, {}):
            return True
        need(current == protected_bytes(self.edge_baseline()), 'EDGE_OVERRIDE_CONFLICT')
        return False

    def install_edge(self):
        import os
        import tempfile

        need(not self.edge_installed(), 'EDGE_OVERRIDE_CONFLICT')
        path = self.edge_path()
        data = self.overlay(EDGE, {})
        fd, tmp = tempfile.mkstemp(prefix='.v20e21-edge-', dir=path.parent)
        try:
            with os.fdopen(fd, 'wb') as f:
                f.write(data)
                os.fchmod(f.fileno(), 0o644)
                f.flush()
                os.fsync(f.fileno())
            need(not self.edge_installed(), 'EDGE_OVERRIDE_CONFLICT')
            os.replace(tmp, path)
            parent = os.open(path.parent, os.O_DIRECTORY)
            try:
                os.fsync(parent)
            finally:
                os.close(parent)
            need(self.edge_installed(), 'EDGE_OVERRIDE_INSTALL')
        finally:
            if os.path.lexists(tmp):
                os.unlink(tmp)

    def verify_adopted(self, n, row, svc, nets, image_id):
        spec = self.specs[n]
        labels = row['Config'].get('Labels') or {}
        need(n in ADOPTED and healthy(row)
             and ops.service_labels(row, spec)
             and labels.get('com.docker.compose.project.config_files') == ','.join(spec['compose_files'])
             and row['Image'] == image_id and row['Config']['Image'] == self.refs[n]
             and set(row['NetworkSettings']['Networks']) == set(nets)
             and not row['HostConfig']['Privileged']
             and not any((row['NetworkSettings']['Ports'] or {}).values()), 'ADOPTED_AUXILIARY_DRIFT')
        need(row['HostConfig']['RestartPolicy']['Name'] == 'unless-stopped', 'AUXILIARY_RESTART_POLICY')
        need(all(review.env_map(row).get(k) == v for k, v in svc.get('environment', {}).items() if v is not None),
             'AUXILIARY_ENV_DRIFT')
        for k, live_key in (('command', 'Cmd'), ('entrypoint', 'Entrypoint')):
            if svc.get(k) is not None:
                need(svc[k] == row['Config'][live_key], 'AUXILIARY_COMMAND_DRIFT')
        expected = {(v['source'], v['target'], not bool(v.get('read_only'))) for v in svc.get('volumes', []) if v['type'] == 'bind'}
        actual = {(m['Source'], m['Destination'], m['RW']) for m in row['Mounts'] if m['Type'] == 'bind'}
        work = Path(spec['working_directory'])
        required = {(str(work / 'relay.cjs'), '/run/stripe-relay.cjs', False)} if n == RELAY else {
            (str(work / 'Caddyfile'), '/etc/caddy/Caddyfile', False),
            (str(work / 'data'), '/data', True), (str(work / 'config'), '/config', True)}
        need(expected == actual == required and len(row['Mounts']) == len(required), 'AUXILIARY_MOUNT_DRIFT')
        for source, target, rw in actual:
            if target in ('/run/stripe-relay.cjs', '/etc/caddy/Caddyfile'):
                need(not rw and source in self.cfg['files'].keys() | self.cfg['dependencies'].keys(), 'AUXILIARY_FILE_PIN')
        if n == RELAY:
            need(row['NetworkSettings']['Networks'][STRIPE]['IPAddress'] == self.cfg['relay_ip'] == '192.168.64.254', 'RELAY_ADDRESS')
        else:
            need('payment-internal.zoeskoul.com' in row['NetworkSettings']['Networks'][CHANNEL]['Aliases'], 'PRIVATE_DNS')
        return row['Id']

    def start(self, n, generations):
        need(n not in ADOPTED, 'ADOPTED_AUXILIARY_MUST_NOT_RECREATE')
        s = self.specs[n]
        cmd = self.compose(n)
        data = self.overlay(n, generations)
        if data:
            path = self.directory / (n + '.override.yml')
            persist(path, data)
            cmd += ['-f', str(path)]
        db.command(cmd + ['up', '-d', '--no-deps', '--no-build', '--pull', 'never', s['service']], timeout=300)

    def verify(self, n, row, plan, gens):
        svc, nets = self.render(n, gens)
        if n in ADOPTED:
            need(row['Id'] == plan['adopted'][n] and plan['rendered'][n] == digest([svc, nets]), 'ADOPTED_AUXILIARY_DRIFT')
            return self.verify_adopted(n, row, svc, nets, plan['images'][n])
        need(
            plan['rendered'][n] == digest([svc, nets])
            and ops.service_labels(row, self.specs[n])
            and row['Image'] == plan['images'][n]
            and row['Config']['Image'] == self.refs[n]
            and set(row['NetworkSettings']['Networks']) == set(nets)
            and live_ports_match(n, row),
            'SERVICE_DRIFT',
        )
        check_private_interface(n)
        env = review.env_map(row)
        need(
            all(env.get(k) == v for k, v in svc.get('environment', {}).items() if v is not None)
            and not forbidden_provider_keys(n, env),
            'LIVE_ENV_DRIFT',
        )
        for v in svc.get('volumes', []):
            if v['type'] == 'bind':
                need(
                    any(
                        m['Destination'] == v['target']
                        and m['Source'] == v['source']
                        and m['RW'] is not bool(v.get('read_only'))
                        for m in row['Mounts']
                    ),
                    'LIVE_MOUNT_DRIFT',
                )
        if n == RELAY:
            need(row['NetworkSettings']['Networks'][STRIPE]['IPAddress'] == self.cfg['relay_ip'], 'RELAY_ADDRESS')
        if n == PRIVATE:
            need(
                'payment-internal.zoeskoul.com' in row['NetworkSettings']['Networks'][CHANNEL]['Aliases'],
                'PRIVATE_DNS',
            )
        if n == PAYMENT:
            need(row['HostConfig']['ExtraHosts'] == ['api.stripe.com:' + self.cfg['relay_ip']], 'RELAY_OVERRIDE')
        if n not in (PRIVATE, RELAY, SOCIAL):
            need('Health' in row['State'], 'HEALTHCHECK_ABSENT')
        end = time.monotonic() + 240
        while not healthy(row):
            need(time.monotonic() < end and row['State']['Running'], 'UNHEALTHY_SERVICE')
            time.sleep(3)
            row = checks.inspect(checks.D, 'container', row['Id'])
        return row['Id']


PROBE = r"""
const crypto=require('crypto'),e=process.env;
(async()=>{
 const origin=e.PAYMENT_INTERNAL_ORIGIN;
 const get=(p,h={})=>fetch(origin+p,{headers:h,redirect:'manual',signal:AbortSignal.timeout(7000)});
 const ready=await get('/ready');
 if(!ready.ok||(await ready.json()).ready!==true)throw Error();
 const path='/internal/worker';
 for(const signed of [false,true]){
   const h={};
   if(signed){
     const meta=['payment.v2','live','GET',path,'worker',crypto.randomUUID(),String(Date.now()),
       e.PAYMENT_MERCHANT_GENERATION,null,null,null,null,null,null,null];
     ['x-service','x-nonce','x-time','x-payment-generation'].forEach((k,i)=>h[k]=meta[4+i]);
     h['x-payment-signature']=crypto.createHmac('sha256',Buffer.alloc(32)).update(JSON.stringify(meta)).digest('hex');
   }
   if((await get(path,h)).status!==403)throw Error();
 }
})().catch(()=>process.exit(1))
"""
TLS = """
const tls=require('tls'),dns=require('dns');
dns.lookup('api.stripe.com',(err,ip)=>{
 if(err||ip!==process.argv[1])process.exit(1);
 const s=tls.connect({host:ip,port:443,servername:'api.stripe.com',rejectUnauthorized:true},
 ()=>{if(!s.authorized)process.exit(1);s.end()});
 s.setTimeout(8000,()=>process.exit(1));s.on('error',()=>process.exit(1));
});
"""


def probes(ip):
    for n in CALLERS:
        db.command(checks.D + ['exec', n, 'node', '-e', PROBE])
    db.command(checks.D + ['exec', PAYMENT, 'node', '-e', TLS, ip])


def render_historical_compose(spec, files):
    # V20E14R3 captured the entire Compose project with every profile enabled.
    # Use exactly the same scope; do not discard inactive service definitions.
    return json.loads(db.command(
        ops.compose_command(checks, dict(spec, compose_files=files))
        + ['--env-file', spec['env_file'], '--profile', '*', 'config', '--format', 'json']
    ))


def baseline(docs, live, networks_now, services, edge):
    v9, inputs, render, plan = [docs[t] for t in ('V20E9', 'V20E11', 'V20E13R', 'V20E14R3')]
    need(
        plan['edge_source'] == '/opt/edge-proxy/Caddyfile'
        and plan['edge_source_sha256'] == deploy.sha(edge.raw['original'])
        and edge.pins['original']
        == digest(read(PREP.parent / Path(docs['V20E15R']['cutover_plan']) / 'edge.before.loaded.private.json'))
        and review.edge_file(list(live.values()))
        == {'path': plan['edge_source'], 'sha256': plan['edge_source_sha256']}
        and edge.state() == ('original', 'original'),
        'EDGE_BASELINE',
    )
    need(
        plan['new_network']['name'] == services.webnet and services.webnet not in networks_now,
        'PRIVATE_WEB_NETWORK',
    )
    for name, net in render['network_memberships'].items():
        need(
            digest(net) == digest({k: networks_now[name][k] for k in ('internal', 'members')}), 'NETWORK_BASELINE'
        )
    for tag, layout in ((11, inputs['container_layout']), (13, render['layout'])):
        for key, expected in layout.items():
            row = live[key.removeprefix('/')]
            labels = row['Config']['Labels'] or {}
            fields = ['project', 'project.working_dir', 'project.config_files', 'service']
            compose = {'com.docker.compose.' + k: labels.get('com.docker.compose.' + k) for k in fields}
            data = dict(
                networks=sorted(row['NetworkSettings']['Networks']),
                mounts=[
                    dict(source=m['Source'], destination=m['Destination'], rw=m['RW']) for m in row['Mounts']
                ],
            )
            if tag == 11:
                data.update(id=row['Id'], image=row['Image'], compose=compose)
            else:
                data.update(zip(('project', 'working_dir', 'files', 'service'), compose.values()))
            need(digest(expected) == digest(data), 'LAYOUT_DRIFT')
    for name, meta in plan['services'].items():
        row = live[name]
        need(
            meta['container_id'] == row['Id']
            and meta['image_id'] == row['Image']
            and meta['image_ref'] == row['Config']['Image']
            and meta['networks'] == sorted(row['NetworkSettings']['Networks'])
            and v9['container_baseline']['/' + name]
            == [row['Id'], row['Image'], row['State']['Status'], row['State']['StartedAt'], row['RestartCount']],
            'CUTOVER_SERVICE_IDENTITY',
        )
        spec = services.specs[name]
        files = row['Config']['Labels']['com.docker.compose.project.config_files'].split(',')
        need(
            set(files) == set(meta['compose_file_sha256']) and spec['compose_files'][: len(files)] == files,
            'COMPOSE_SOURCE_DRIFT',
        )
        original = render_historical_compose(spec, files)
        recorded = read(Path(docs['V20E15R']['cutover_plan']) / (name + '.baseline.private.json'))
        need(recorded == original or recorded == original['services'][spec['service']], 'BASELINE_RENDER_DRIFT')
    for key, item in v9['images'].items():
        im = checks.inspect(checks.D, 'image', item['reference'])
        need(item['image_id'] == im['Id'] and item['size_bytes'] == im['Size'], 'CANDIDATE_IMAGE_METADATA')


def retention_plan(repo, plan, live, images, refs, protected):
    pairs = {}
    for n, key in KEYS.items():
        if retention.repo_of(plan['refs'][n]) != repo:
            continue
        current = retention.resolve(images, plan['refs'][n])
        need(live[n]['Image'] == current and healthy(live[n]), 'RETENTION_LIVE_IMAGE')
        pairs[n] = [current]
        if n in plan['rollback']:
            pairs[n].append(retention.resolve(images, plan['rollback'][n]))
    current = {p[0] for p in pairs.values()}
    previous = {p[1] for p in pairs.values() if len(p) > 1}
    result = retention.plan(repo, images, refs, current, previous, protected, accepted=True, track_pairs=pairs)
    for row in result['images']:
        im = next(i for i in images if i['Id'] == row['image_id'])
        row['registry_refs'] = sorted(im.get('RepoDigests') or [])
        row['local_tags'] = sorted(im.get('RepoTags') or [])
        if not row['registry_refs']:
            row['action'] = 'keep'
    result.update(
        track_pairs=pairs,
        current=sorted(current),
        rollback=sorted(previous),
        accepted_runs=[digest(plan)],
        live_containers={n: live[n]['Id'] for n in pairs},
    )
    return result


def cleanup(plan, guard):
    for repo in sorted({retention.repo_of(plan['refs'][n]) for n in KEYS}):

        def refresh():
            guard()
            live = rows()
            images, refs = retention.inventory(checks.D)
            routines = retention.read_routines(deploy.BASE, 'web', 'zile-digital')
            registry = deploy.BASE / 'image-retention-consumers.json'
            extra = [plan['protected'], retention.safe_json(registry) if registry.exists() else {}]
            pins = retention.pending_pins(deploy.BASE, 'web', 'zile-digital', images, live, routines, extra)
            result = retention_plan(repo, plan, live, images, refs, pins)
            for row in result['images']:
                if (
                    row['action'] == 'eligible-after-revalidation'
                    or row['image_id'] in result['rollback'] + result['current']
                ):
                    for ref in row['registry_refs']:
                        if retention.repo_of(ref) == repo:
                            retention.registry_digest_proof(checks.D, ref)
            return result

        review_plan = refresh()

        def record(event, image_id):
            retention.record_retention_event(deploy.BASE, 'web', repo, review_plan, event, image_id)

        retention.execute_plan(
            review_plan, refresh, lambda i: db.command(checks.D + ['image', 'rm', '--no-prune', i]), record
        )
        need(
            not any(r['action'] == 'eligible-after-revalidation' for r in refresh()['images']),
            'RETENTION_REVIEW_REQUIRED',
        )


# List only webhook configuration with the existing service credential. No
# event generation, delivery attempts, retries, or mutation API is exposed.
ENDPOINTS = """
(async()=>{
 const r=await fetch('https://api.stripe.com/v1/webhook_endpoints?limit=100',{
   method:'GET',headers:{Authorization:'Bearer '+process.env.LEARNOIR_STRIPE_SECRET_KEY},
   signal:AbortSignal.timeout(10000),redirect:'error'});
 const j=await r.json();if(!r.ok||j.has_more!==false)throw Error();
 console.log(JSON.stringify(j.data.map(x=>[x.id,x.url,x.status,x.livemode,x.enabled_events])));
})().catch(()=>process.exit(1))
"""


def stripe_endpoint(container, expected, target):
    from coordinated_evidence import WEBHOOK, TARGET

    need(container in (WEB, PAYMENT), 'STRIPE_PROBE_SCOPE')
    endpoints = json.loads(db.command(checks.D + ['exec', container, 'node', '-e', ENDPOINTS]))
    matches = [r for r in endpoints if r[0] == expected['id'] or r[1] in (WEBHOOK, TARGET)]
    need(
        len(matches) == 1
        and matches[0][:3] == [expected['id'], target, 'enabled']
        and matches[0][3] is True
        and sorted(matches[0][4]) == sorted(expected['events']),
        'STRIPE_ENDPOINT_DRIFT',
    )
