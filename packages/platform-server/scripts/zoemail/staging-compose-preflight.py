#!/usr/bin/env python3
"""Render Mail-only staging overlays with dummy credentials on web-stage.

No live configuration changes, image pulls, container starts or database access.
The existing Caddyfile is adapted with and without the candidate fragment.
"""
import argparse
import json
from pathlib import Path
import subprocess

ROOT = Path(__file__).resolve().parents[4]
WEB = ROOT / 'zoe-infra/hosts/web'
FILES = ('docker-compose.zoemail-stage.yml', 'docker-compose.zoemail-stage-mailbox.yml',
         'Caddyfile.zoemail-stage.fragment')

# Compare ordered route graphs, accepting only a bijective rename of adapter
# generated group identifiers. Group membership is request-wide, so never
# discard group fields or normalize each host independently.
ROUTE_CHECKS = r'''
import re

MAIL_HOST = 'mail.zoeskoul.test'
REQUIRED_HOSTS = {'accounts.zoeskoul.test', 'zoeskoul.test', 'zoebuild.test'}


def route_groups(value):
    if isinstance(value, dict):
        if isinstance(value.get('group'), str) and 'handle' in value:
            yield value['group']
        for child in value.values():
            yield from route_groups(child)
    elif isinstance(value, list):
        for child in value:
            yield from route_groups(child)


def route_hosts(route):
    return {host for matcher in route.get('match', [])
            for host in matcher.get('host', [])}


def compare_routes(before, after):
    def check(ok, message):
        if not ok:
            raise ValueError(message)

    def projection(config):
        servers = config['apps']['http']['servers']
        return {name: {key: server[key] for key in
                       ('listen', 'routes', 'errors', 'named_routes') if key in server}
                for name, server in servers.items()}

    old, new = projection(before), projection(after)
    check(set(old) == set(new), 'HTTP server identities changed')
    original_hosts = set()
    mail = []
    # Remove exactly one top-level Mail-only route. A mixed or duplicate host
    # route, or a new host/server, must not pass this additive preflight.
    for name in sorted(old):
        for route in old[name].get('routes', []):
            original_hosts.update(route_hosts(route))
        kept = []
        for route in new[name].get('routes', []):
            hosts = route_hosts(route)
            if MAIL_HOST in hosts:
                check(route.get('match') == [{'host': [MAIL_HOST]}],
                      'Mail route is not an exact standalone host match')
                check(route.get('terminal') is True, 'Mail route must be terminal')
                mail.append(route)
            else:
                kept.append(route)
        if 'routes' in new[name]:
            new[name]['routes'] = kept
    check(REQUIRED_HOSTS <= original_hosts and MAIL_HOST not in original_hosts,
          'existing ingress host set')
    check(len(mail) == 1, 'expected exactly one Mail route')
    check(not (set(route_groups(mail)) & set(route_groups(new))),
          'Mail shares an existing route group')

    forward, reverse = {}, {}
    def equal(a, b, path='servers'):
        check(type(a) is type(b), 'route type changed at ' + path)
        if isinstance(a, dict):
            check(a.keys() == b.keys(), 'route keys changed at ' + path)
            for key in sorted(a):
                x, y = a[key], b[key]
                if (key == 'group' and 'handle' in a and isinstance(x, str)
                        and isinstance(y, str) and re.fullmatch(r'group[0-9]+', x)
                        and re.fullmatch(r'group[0-9]+', y)):
                    check(forward.get(x, y) == y and reverse.get(y, x) == x,
                          'route group membership changed at ' + path)
                    forward[x], reverse[y] = y, x
                else:
                    equal(x, y, path + '.' + key)
        elif isinstance(a, list):
            check(len(a) == len(b), 'route list length changed at ' + path)
            for index, (x, y) in enumerate(zip(a, b)):
                equal(x, y, path + '[' + str(index) + ']')
        else:
            check(a == b, 'route value changed at ' + path)
    equal(old, new)
    return mail[0], sum(x != y for x, y in forward.items())


def route_self_test():
    import copy
    def host(name, group):
        return {'match':[{'host':[name]}], 'terminal':True,
                'handle':[{'handler':'subroute','routes':[
                    {'group':group,'match':[{'path':['/idp/*']}],
                     'handle':[{'handler':'reverse_proxy','upstreams':[{'dial':'idp:8080'}]}]},
                    {'group':group,'handle':[{'handler':'static_response','status_code':404}]}]}]}
    def cfg(routes):
        return {'apps':{'http':{'servers':{'srv0':{'listen':[':443'],'routes':routes}}}}}
    old = cfg([host('accounts.zoeskoul.test','group0'),
               host('zoeskoul.test','group1'),host('zoebuild.test','group2')])
    candidate = cfg([host('accounts.zoeskoul.test','group2'),
                     host(MAIL_HOST,'group0'),host('zoeskoul.test','group3'),
                     host('zoebuild.test','group4')])
    assert compare_routes(old, candidate)[1] == 3
    assert compare_routes(old, cfg(old['apps']['http']['servers']['srv0']['routes'] +
                                  [host(MAIL_HOST,'group9')]))[1] == 0
    def routes(c): return c['apps']['http']['servers']['srv0']['routes']
    def nested(c,i): return routes(c)[i]['handle'][0]['routes']
    mutations = [
        lambda c: nested(c,0)[0]['handle'][0]['upstreams'][0].update(dial='wrong:80'),
        lambda c: nested(c,0)[0]['match'][0].update(path=['/*']),
        lambda c: nested(c,0)[1].update(group='group7'),
        lambda c: [r.update(group='group2') for r in nested(c,2)],
        lambda c: [r.update(group='group2') for r in nested(c,1)],
        lambda c: routes(c).reverse(),
        lambda c: routes(c).append(host('extra.test','group8')),
        lambda c: routes(c)[1]['match'][0]['host'].append('zoeskoul.test'),
        lambda c: routes(c)[1].update(terminal=False),
        lambda c: routes(c).insert(0,{'handle':[{'handler':'static_response','status_code':200}]}),
        lambda c: c['apps']['http']['servers']['srv0'].update(listen=[':80']),
        lambda c: nested(c,0)[0]['handle'][0].update(headers={'request':{'set':{'Host':['wrong.test']}}}),
    ]
    for mutate in mutations:
        changed = copy.deepcopy(candidate)
        mutate(changed)
        try:
            compare_routes(old, changed)
        except ValueError:
            continue
        raise AssertionError('unsafe route mutation accepted')
    print('CADDY_ROUTE_COMPARATOR_SELF_TEST=PASS (2 accepted, 12 rejected)')
'''

REMOTE = r'''
import json, os, socket, subprocess, tempfile
from pathlib import Path

def require(ok, label):
    if not ok:
        raise SystemExit('REFUSED: ' + label)

def run(label, argv, data=None, env=None, cwd=None):
    p = subprocess.run(argv, input=data, text=True, capture_output=True, env=env, cwd=cwd)
    require(p.returncode == 0, label + ' (command failed; private output withheld)')
    return p.stdout

require(socket.gethostname() == 'web-stage', 'wrong host')
with tempfile.TemporaryDirectory(prefix='zoemail-compose-review-') as directory:
    root = Path(directory)
    for name, content in SOURCES.items():
        (root / name).write_text(content)
    dummy = root / 'dummy.env'
    dummy.write_text('DATABASE_URL=postgresql://example:dummy@zoeskoul-postgres17:5432/zoeskoul\n'
                     'ZOEMAIL_RUNTIME_LOGIN=zoe_mail_tenant_dummy\nZOEMAIL_BUSINESS=dummy\n'
                     'AUTH_SECRET=dummy-only-not-a-runtime-secret\n')
    dummy.chmod(0o600)
    scanner = root / 'scanner'
    scanner.mkdir()
    image = 'ghcr.io/jhector1/zoeskoul-zoemail-staging@sha256:' + '0'*64
    env = dict(os.environ, ZOEMAIL_STAGE_IMAGE=image, ZOEMAIL_STAGE_RUNTIME_ENV=str(dummy),
               ZOEMAIL_STAGE_SCANNER_DIRECTORY=str(scanner), ZOEMAIL_STAGE_SCANNER_GID='12345',
               ZOEMAIL_STAGE_PROVIDER_PROFILES='{"example.test":{"imap":"imap.example.test","smtp":"smtp.example.test","port":465}}',
               ZOEMAIL_STAGE_APPROVED_ACCOUNTS='mailbox@example.test')
    args = ['docker', 'compose', '--project-name', 'zoemail-render-only',
            '--profile', 'zoemail-stage', '--profile', 'zoemail-stage-sync',
            '-f', str(root / 'docker-compose.zoemail-stage.yml')]
    def render(mailbox):
        more = ['-f', str(root / 'docker-compose.zoemail-stage-mailbox.yml')] if mailbox else []
        return json.loads(run('Compose render', args+more+['config','--format','json'], env=env, cwd=root))
    for mailbox in (False, True):
        cfg = render(mailbox)
        require(set(cfg['services']) == {'zoemail','zoemail-sync'}, 'unexpected services')
        web, worker = (cfg['services'][key] for key in ('zoemail','zoemail-sync'))
        for service in (web, worker):
            e = service['environment']
            require(service['image'] == image and not service.get('ports'), 'image or exposed host port')
            require(not service.get('privileged') and 'ALL' in service.get('cap_drop', []), 'container privilege')
            require(e['NODE_ENV'] == 'production' and e['ZOESKOUL_ACCOUNTS_CENTRAL_STAGING'] == 'true' and
                    e['ZOESKOUL_ACCOUNTS_CENTRAL_PROD'] == 'false' and e['ZOEMAIL_LOCAL'] == '0', 'staging guard')
            for flag in ('ZOEMAIL_STAGING_SEND_ENABLED','ZOEMAIL_STAGING_FORMS_ENABLED',
                         'ZOEMAIL_STAGING_STUDIO_ENABLED','ZOEMAIL_AI_ENABLED','ZOEMAIL_TRACKING'):
                require(e[flag] == '0', 'unapproved lane: '+flag)
            require(not e['ZOEMAIL_POSTAL'] and not e['ZOEMAIL_APPROVED_RECIPIENTS'], 'outbound delivery gate')
            require(e['ZOEMAIL_STAGING_MAILBOX_ENABLED'] == ('1' if mailbox else '0'), 'mailbox gate')
            require(e['ZOEMAIL_STAGING_SYNC_ENABLED'] == ('1' if mailbox and service is worker else '0'), 'sync gate')
            if mailbox:
                require(e['ZOEMAIL_CLAMD_SOCKET'] == '/run/zoemail/clamd.sock', 'scanner socket')
                mounts = service.get('volumes', [])
                require(len(mounts) == 1 and mounts[0]['target'] == '/run/zoemail' and
                        mounts[0].get('read_only') is True and mounts[0].get('bind', {}).get('create_host_path') is False,
                        'scanner mount')
                require(str(12345) in list(map(str,service.get('group_add',[]))), 'scanner group')
            else:
                require(not service.get('volumes'), 'base scanner mount')
        extra = {'mail_stage_provider'} if mailbox else set()
        require(set(web['networks']) == {'mail_stage_ingress','mail_stage_database','mail_stage_identity'}|extra, 'web networks')
        require(set(worker['networks']) == {'mail_stage_database'}|extra, 'worker networks')
        require(worker['command'] == ['node','--import','tsx','src/worker.ts'] and
                not worker.get('expose') and not worker.get('healthcheck'), 'worker process')
        require(cfg['networks']['mail_stage_database']['name'] == 'zoeskoul_db_private' and
                cfg['networks']['mail_stage_identity']['name'] == 'zoeskoul-build-handoff-private', 'shared network identities')
        if mailbox:
            require(cfg['networks']['mail_stage_provider']['name'] == 'zoeskoul-zoemail-stage-provider-outbound', 'provider network identity')
        print(('MAILBOX' if mailbox else 'BASE')+'_COMPOSE_RENDER=PASS')

# Adapt only: no Caddy reload, validation provisioning or modifications to /data.
container = 'zoebuild-stage-caddy'
current = run('Caddy source', ['docker','exec',container,'cat','/etc/caddy/Caddyfile'])
fragment = SOURCES['Caddyfile.zoemail-stage.fragment']
require('mail.zoeskoul.test' not in current, 'Mail ingress already present; review existing route')
def adapt(source):
    return json.loads(run('Caddy adaptation', ['docker','exec','-i',container,'caddy','adapt',
                      '--config','/dev/stdin','--adapter','caddyfile'], data=source))
try:
    mail_route, renumbered = compare_routes(adapt(current), adapt(current.rstrip()+'\n\n'+fragment+'\n'))
except (ValueError, KeyError, TypeError) as exc:
    # Comparator errors contain paths/labels only, never actual config values.
    require(False, 'existing ingress route changed: ' + (str(exc) if isinstance(exc, ValueError) else type(exc).__name__))
print('CADDY_GENERATED_ROUTE_GROUPS_RENAMED=' + str(renumbered))
mail = json.dumps(mail_route,sort_keys=True)
require('zoemail:3006' in mail and '/api/application' not in mail and '/api/events' not in mail and '/api/unsubscribe' not in mail,
        'Mail private endpoint exposure')
print('CADDY_EXISTING_HOST_ROUTES_PRESERVED=PASS')
print('V1J7A_READ_ONLY_PREFLIGHT=PASS')
'''


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--self-test', action='store_true')
    args = parser.parse_args()
    source = {name: (WEB / name).read_text() for name in FILES}
    code = 'SOURCES = ' + repr(source) + '\n' + ROUTE_CHECKS + '\n' + REMOTE
    compile(code, '<remote-preflight>', 'exec')
    if args.self_test:
        namespace = {}
        exec(ROUTE_CHECKS, namespace)
        namespace['route_self_test']()
        print('V1J7A_PREFLIGHT_SYNTAX=PASS (remote not executed)')
        return
    subprocess.run(['ssh','-T','web-stage','python3','-'], input=code, text=True, check=True)


if __name__ == '__main__':
    main()
