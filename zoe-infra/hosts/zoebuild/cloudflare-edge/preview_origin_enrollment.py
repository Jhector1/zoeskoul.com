#!/usr/bin/env python3
"""Exact Pages preview origin enrollment; no preview provider cutover."""
import argparse
import fcntl
import getpass
import hashlib
import hmac
import http.client
import json
import os
import re
import secrets
import shlex
import socket
import stat
import sys
import urllib.parse
from pathlib import Path

import origin_integration as origin
import tunnel_connector as connector

HOST = 'preview-origin.zoeskoul.com'
PUBLISH = 'publish-origin.zoebuild.site'
GATEWAY = '172.30.0.1'
TARGET = '10.203.1.1'
PORT = 33110
SIGNER_PORT = 33005
SOCKET = 'zoebuild-preview-origin-bridge.socket'
SERVICE = 'zoebuild-preview-origin-bridge.service'
SIGNER = 'zoebuild-web-zoebuild-ingress-signer-1'
TUNNEL = '84a2875d-5d23-4c1b-b02c-f5f8eeb51fc8'
ACCOUNT = '2fc9ab68e709b1df1979a185b8f49040'
need = connector.need


def route_plan(config, dns):
    """Only accept the exact retained publication + catchall topology."""
    need(isinstance(config, dict), 'PREVIEW_TUNNEL_CONFIG')
    need(set(config) <= {'ingress', 'originRequest', 'warp-routing'}
         and config.get('originRequest') in (None, {})
         and ('warp-routing' not in config or config['warp-routing'] == {'enabled': False}),
         'PREVIEW_TUNNEL_GLOBAL_SETTINGS_REVIEW')
    ingress = config.get('ingress')
    need(isinstance(ingress, list) and len(ingress) in (2, 3),
         'PREVIEW_TUNNEL_SCOPE')
    publish, catchall = ingress[0], ingress[-1]
    preview = {'hostname': HOST, 'service': f'http://{GATEWAY}:{PORT}'}
    need(publish == {'hostname': PUBLISH, 'service': f'http://{GATEWAY}:33109'},
         'PREVIEW_PUBLICATION_ROUTE_DRIFT')
    need(catchall == {'service': 'http_status:404'}, 'PREVIEW_CATCHALL_DRIFT')
    if len(ingress) == 3:
        need(ingress[1] == preview, 'PREVIEW_EXISTING_ROUTE_DRIFT')
    need(isinstance(dns, list) and len(dns) <= 1, 'PREVIEW_DNS_CONFLICT')
    if dns:
        record = dns[0]
        need(record.get('name') == HOST and record.get('type') == 'CNAME'
             and record.get('content') == TUNNEL + '.cfargotunnel.com'
             and record.get('proxied') is True, 'PREVIEW_DNS_CONFLICT')
    return {'routePresent': len(ingress) == 3, 'dnsPresent': bool(dns),
            'route': preview, 'retainedPublication': True}


def provider_inventory(token):
    import preflight
    version, config = preflight.tunnel_config(ACCOUNT, TUNNEL, token)
    z = preflight.zone('zoeskoul.com', token)
    need(z.get('status') == 'active' and z.get('account', {}).get('id') == ACCOUNT,
         'PREVIEW_ZONE_ACCOUNT')
    query = urllib.parse.urlencode({'name': HOST, 'per_page': 100})
    data = preflight.get_api('/zones/' + z['id'] + '/dns_records?' + query, token)
    info = data.get('result_info')
    need(isinstance(info, dict) and type(info.get('total_pages')) is int
         and 0 <= info['total_pages'] <= 1 and type(info.get('total_count')) is int
         and info['total_count'] == len(data['result']), 'PREVIEW_DNS_INCOMPLETE')
    plan = route_plan(config, data['result'])
    candidate = {**config, 'ingress': config['ingress'] if plan['routePresent']
                 else [config['ingress'][0], plan['route'], config['ingress'][-1]]}
    return {**plan, 'version': version, 'accountId': ACCOUNT, 'tunnelId': TUNNEL,
            'zoneId': z['id'], 'configSha256': preflight.fingerprint(config),
            'candidateSha256': preflight.fingerprint(candidate),
            'dnsSha256': preflight.fingerprint(data['result'])}, candidate


def provider_plan():
    import preflight
    token = getpass.getpass('Cloudflare scoped Tunnel/Zone/DNS READ API token (not saved): ')
    need(bool(token.strip()), 'PREVIEW_PROVIDER_TOKEN_REQUIRED')
    plan, _ = provider_inventory(token)
    print('PREVIEW_ORIGIN_PLAN=' + json.dumps(plan))
    print('PREVIEW_ORIGIN_PLAN_SHA256=' + preflight.fingerprint(plan))
    print('PROVIDER_MUTATED=NO PREVIEW_CUTOVER_AUTHORIZED=NO')


def apply_provider(expected, image, read_token, write_token, *,
                   inventory=provider_inventory, host_check=None, request=None):
    """Enroll only the reviewed exact origin. Never retry uncertain writes."""
    import preflight
    need(re.fullmatch(r'[a-f0-9]{64}', expected) and read_token and write_token
         and read_token != write_token, 'PREVIEW_PROVIDER_REVIEW_OR_TOKEN_SCOPE')
    need(re.fullmatch(r'ghcr\.io/jhector1/zoeskoul-zoebuild-ingress-signer@sha256:[a-f0-9]{64}', image),
         'PREVIEW_SIGNER_IMAGE_REQUIRED')
    request = request or preflight.request_url
    host_check = host_check or (lambda: local('verify', image))
    def observe():
        plan, candidate = inventory(read_token)
        need(plan['accountId'] == ACCOUNT and plan['tunnelId'] == TUNNEL and
             re.fullmatch(r'[a-f0-9]{32}', plan['zoneId']), 'PREVIEW_PROVIDER_IDENTITY')
        need(preflight.fingerprint(candidate) == plan['candidateSha256'],
             'PREVIEW_CANDIDATE_DRIFT')
        return plan, candidate
    plan, candidate = observe()
    need(preflight.fingerprint(plan) == expected, 'PREVIEW_PROVIDER_PLAN_DRIFT')
    host_check()
    plan, candidate = observe()
    need(preflight.fingerprint(plan) == expected, 'PREVIEW_PROVIDER_PLAN_DRIFT')
    zone_id = plan['zoneId']
    def checked():
        new, cand = observe()
        need(new['zoneId'] == zone_id, 'PREVIEW_ZONE_DRIFT')
        return new, cand
    def write(method, path, payload):
        result = json.loads(request(preflight.API + path, write_token, method, payload))
        need(isinstance(result, dict) and result.get('success') is True
             and isinstance(result.get('result'), dict), 'PREVIEW_PROVIDER_WRITE_UNCONFIRMED')
    attempted = False
    try:
        if not plan['routePresent']:
            attempted = True
            print('PREVIEW_PROVIDER_DISPATCH=add-exact-route', flush=True)
            write('PUT', f'/accounts/{ACCOUNT}/cfd_tunnel/{TUNNEL}/configurations',
                  {'config': candidate})
            new, _ = checked()
            need(new['routePresent'] and new['version'] > plan['version']
                 and new['configSha256'] == plan['candidateSha256']
                 and new['dnsSha256'] == plan['dnsSha256'], 'PREVIEW_ROUTE_WRITE_UNCONFIRMED')
            plan = new
        if not plan['dnsPresent']:
            new, _ = checked()
            need(preflight.fingerprint(new) == preflight.fingerprint(plan), 'PREVIEW_DNS_PREWRITE_DRIFT')
            attempted = True
            print('PREVIEW_PROVIDER_DISPATCH=create-exact-dns', flush=True)
            write('POST', f'/zones/{zone_id}/dns_records',
                  {'type': 'CNAME', 'name': HOST, 'content': TUNNEL+'.cfargotunnel.com',
                   'proxied': True, 'ttl': 1})
            new, _ = checked()
            need(new['routePresent'] and new['dnsPresent'] and new['version'] == plan['version']
                 and new['configSha256'] == plan['configSha256'], 'PREVIEW_DNS_WRITE_UNCONFIRMED')
            plan = new
        need(plan['routePresent'] and plan['dnsPresent'], 'PREVIEW_ORIGIN_NOT_ENROLLED')
    except Exception:
        if attempted:
            print('PREVIEW_PROVIDER_OUTCOME=UNCONFIRMED RUN_FRESH_READ_ONLY_PLAN=YES NO_AUTOMATIC_RETRY=YES',
                  file=sys.stderr, flush=True)
        raise
    print('PREVIEW_ORIGIN_ENROLLMENT=PASS PROVIDER_WRITES_DISPATCHED='+('YES' if attempted else 'NO'))
    print('PUBLICATION_ROUTE_PRESERVED=YES PREVIEW_CUTOVER_AUTHORIZED=NO APPLICATION_RESTARTED=NO')


def unit_files(bridge):
    need(re.fullmatch(r'[A-Za-z0-9_-]{1,15}', bridge), 'PREVIEW_BRIDGE_NAME')
    return {
        SOCKET: f'''[Unit]
Description=ZoeBuild preview origin on connector bridge only
Requires=docker.service
After=docker.service
[Socket]
ListenStream={GATEWAY}:{PORT}
BindToDevice={bridge}
Accept=no
[Install]
WantedBy=sockets.target
''',
        SERVICE: f'''[Unit]
Description=ZoeBuild authenticated preview signer byte relay
[Service]
DynamicUser=yes
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
RestrictAddressFamilies=AF_UNIX AF_INET
ExecStart=/usr/lib/systemd/systemd-socket-proxyd {TARGET}:{SIGNER_PORT}
'''
    }


def addresses(port):
    return [row.split()[3] for row in origin.output(
        ['/usr/bin/ss', '-H', '-ltn', 'sport = :' + str(port)]).splitlines() if row]


def check_listener(rows, bridge, *, required):
    allowed = (f'{GATEWAY}:{PORT}', f'{GATEWAY}%{bridge}:{PORT}')
    need((not rows and not required) or (len(rows) == 1 and rows[0] in allowed),
         'PREVIEW_LISTENER_SCOPE')
    return bool(rows)


def denied(address, port, path):
    conn = http.client.HTTPConnection(address, port, timeout=5)
    try:
        conn.request('GET', path, headers={'Host': HOST})
        res = conn.getresponse()
        need(res.status == 403, 'PREVIEW_UNSIGNED_REQUEST_NOT_DENIED')
    finally:
        conn.close()


def read_preview_master():
    path = Path('/var/lib/zoebuild-deploy/media-secrets/zoebuild-cloudflare-preview.json')
    for parent in reversed(path.parents):
        st=parent.lstat()
        need(stat.S_ISDIR(st.st_mode) and st.st_uid==0 and not st.st_mode&0o022,
             'PREVIEW_SIGNER_SECRET_PARENT')
    fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
    try:
        st=os.fstat(fd)
        need(stat.S_ISREG(st.st_mode) and st.st_uid==1000 and stat.S_IMODE(st.st_mode)==0o600
             and st.st_nlink==1 and st.st_size==77, 'PREVIEW_SIGNER_SECRET_FILE')
        raw=os.read(fd,78)
        need(bool(re.fullmatch(rb'\{"secret":"[a-f0-9]{64}"\}',raw)), 'PREVIEW_SIGNER_SECRET_FORMAT')
        return json.loads(raw)['secret']
    finally:os.close(fd)


def signer_ready(image):
    row = connector.inspect('container', SIGNER)
    need(row['State']['Running'], 'PREVIEW_SIGNER_STOPPED')
    ports = row['NetworkSettings']['Ports'].get('8090/tcp')
    need(ports == [{'HostIp': TARGET, 'HostPort': str(SIGNER_PORT)}],
         'PREVIEW_SIGNER_PORT_DRIFT')
    need(addresses(SIGNER_PORT) == [f'{TARGET}:{SIGNER_PORT}'],
         'PREVIEW_SIGNER_LISTENER_SCOPE')
    env = dict(v.split('=', 1) for v in row['Config']['Env'] if '=' in v)
    path = '/var/lib/zoebuild-deploy/media-secrets/zoebuild-cloudflare-preview.json'
    target = '/run/zoebuild-cloudflare-preview.json'
    flag = env.get('ZOEBUILD_CLOUDFLARE_PREVIEW_CONFIG_FILE')
    matches = [m for m in row.get('Mounts', []) if m.get('Destination') == target]
    need(not any(env.get(k) for k in ('ZOEBUILD_CLOUDFLARE_PREVIEW_DOMAIN',
             'ZOEBUILD_CLOUDFLARE_PREVIEW_ORIGIN_HOST','ZOEBUILD_CLOUDFLARE_PREVIEW_EDGE_SECRET')),
         'PREVIEW_SIGNER_LEGACY_ENV_CONFLICT')
    ready = bool(flag or matches)
    if ready:
        need(flag == target and len(matches) == 1 and matches[0].get('Type') == 'bind'
             and matches[0].get('Source') == path and matches[0].get('RW') is False,
             'PREVIEW_SIGNER_CONFIG_MOUNT')
    # Host reads the same protected mount only for a signed live verification.
    # Status never prints or loads the master credential.
    if image:
        need(re.fullmatch(r'ghcr\.io/jhector1/zoeskoul-zoebuild-ingress-signer@sha256:[a-f0-9]{64}', image)
             and row['Config']['Image'] == image, 'PREVIEW_SIGNER_IMAGE_MISMATCH')
        need(ready, 'PREVIEW_SIGNER_NOT_CONFIGURED')
        pinned = connector.inspect('image', image)
        need(image in pinned.get('RepoDigests', []) and pinned.get('Id') == row.get('Image'),
             'PREVIEW_SIGNER_IMAGE_ID_DRIFT')
        for path in ('/', '/_zoebuild_internal/health'):
            denied(TARGET, SIGNER_PORT, path)
        # Signed, nonce-bound transport proof from the actual selected signer.
        # Credential remains inside the protected host process.
        import base64
        fixture = 'zoebuild-edge-canary'
        label = 'p-'+base64.b32encode(fixture.encode()).decode().lower().rstrip('=')+'-'+hashlib.sha256(fixture.encode()).hexdigest()[:10]
        host = label+'.pages.dev'
        key = hmac.new(read_preview_master().encode(),
                       ('pages-preview-edge-v1\n'+host).encode(), hashlib.sha256).hexdigest()
        nonce = secrets.token_hex(16)
        expected = hmac.new(key.encode(), '\n'.join(['preview-transport-v1', HOST, host, nonce]).encode(), hashlib.sha256).hexdigest().encode()
        conn = http.client.HTTPConnection(TARGET, SIGNER_PORT, timeout=5)
        try:
            conn.request('GET', '/_zoebuild_internal/preview-transport-probe/v1?nonce='+nonce,
                         headers={'Host': HOST, 'X-Zoebuild-Cloudflare-Preview-Auth': key,
                                  'X-Zoebuild-Cloudflare-Preview-Host': host,
                                  'X-Zoebuild-Cloudflare-Preview-Ip': '192.0.2.1'})
            res = conn.getresponse()
            need(res.status == 200 and 'no-store' in res.getheader('cache-control', '').lower()
                 and hmac.compare_digest(res.read(65), expected), 'PREVIEW_SIGNER_PROOF_FAILED')
        finally:
            conn.close()
    return ready


def host(action, hostname, image):
    need(os.geteuid() == 0 and socket.gethostname() == hostname, 'PREVIEW_HOST_IDENTITY')
    st = connector.BASE.lstat()
    need(stat.S_ISDIR(st.st_mode) and st.st_uid == 0 and not st.st_mode & 0o022,
         'PREVIEW_DEPLOYMENT_ROOT_UNSAFE')
    flags = os.O_RDONLY if action in ('status', 'verify') else os.O_RDWR
    fd = os.open(connector.BASE / 'deployment.lock', flags | os.O_NOFOLLOW)
    try:
        st = os.fstat(fd)
        need(stat.S_ISREG(st.st_mode) and st.st_uid == 0 and not st.st_mode & 0o077,
             'PREVIEW_LOCK_UNSAFE')
        fcntl.flock(fd, (fcntl.LOCK_SH if action in ('status', 'verify') else fcntl.LOCK_EX) | fcntl.LOCK_NB)
        gateway, bridge, _ = origin.bridge_details(TUNNEL)
        need(gateway == GATEWAY, 'PREVIEW_GATEWAY_DRIFT')
        publication = addresses(33109)
        need(len(publication) == 2 and set(publication) in (
             {'127.0.0.1:33109', f'{GATEWAY}%{bridge}:33109'},
             {'127.0.0.1:33109', f'{GATEWAY}:33109'}),
             'PREVIEW_RETAINED_PUBLICATION_LISTENER_DRIFT')
        ready = signer_ready(image if action in ('install', 'verify') else '')
        present = check_listener(addresses(PORT), bridge, required=False)
        files = unit_files(bridge)
        for name, data in files.items():
            p = origin.SYSTEMD / name
            if os.path.lexists(p):
                need(origin.safe_root_file(p) == data.encode(), 'PREVIEW_UNIT_DRIFT')
        if present:
            need(all((origin.SYSTEMD / name).is_file() for name in files),
                 'PREVIEW_UNMANAGED_LISTENER')
        if action == 'verify':
            need(present, 'PREVIEW_RELAY_NOT_LISTENING')
            origin.output(['/usr/bin/systemctl', 'is-active', '--quiet', SOCKET])
        if action == 'install':
            for name, data in files.items():
                origin.install_exact(origin.SYSTEMD / name, data.encode())
            origin.output(['/usr/bin/systemd-analyze', 'verify', *(str(origin.SYSTEMD / n) for n in files)])
            origin.output(['/usr/bin/systemctl', 'daemon-reload'])
            origin.output(['/usr/bin/systemctl', 'enable', '--now', SOCKET])
            check_listener(addresses(PORT), bridge, required=True)
            # Host loopback cannot exercise SO_BINDTODEVICE. Public negative
            # and positive canary must still be proven before cutover.
            present = True
        signer = connector.inspect('container', SIGNER)
        ref = signer['Config'].get('Image', '')
        safe_ref = ref if re.fullmatch(r'ghcr\.io/jhector1/zoeskoul-zoebuild-ingress-signer@sha256:[a-f0-9]{64}', ref) else None
        print('PREVIEW_RELAY_STATUS=' + json.dumps({'gateway': gateway, 'bridge': bridge,
              'signerConfigured': ready, 'signerImage': safe_ref, 'relayListening': present,
              'publicationListenerPreserved': True}))
        print('PROVIDER_MUTATED=NO APPLICATION_RESTARTED=NO PREVIEW_CUTOVER_AUTHORIZED=NO')
    finally:
        os.close(fd)


def local(action, image):
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent / 'production/deployment'))
    import deploy as engine
    m = engine.manifest(engine.HERE / 'release-v1.json')
    modules = [('tunnel_connector', connector), ('origin_integration', origin)]
    loader = 'import sys,types\n'
    for name, mod in modules:
        loader += ('m=types.ModuleType(' + repr(name) + ');sys.modules[m.__name__]=m\n'
                   + 'exec(compile(' + repr(Path(mod.__file__).read_text()) + ','
                   + repr(name) + ',"exec"),m.__dict__)\n')
    loader += ('ns={"__name__":"remote_preview_origin"}\nexec(compile('
               + repr(Path(__file__).read_text()) + ',"preview_origin","exec"),ns)\n'
               + 'try:ns["host"](*sys.argv[1:])\nexcept Exception as e:\n'
               + ' print("PREVIEW_ORIGIN_BLOCKED="+(str(e) if isinstance(e,RuntimeError) else type(e).__name__),file=sys.stderr);sys.exit(1)\n')
    args = [action, m['HOSTS']['web'][1], image]
    engine.ssh(m, 'web', 'sudo /usr/bin/python3 -I -B -c ' + shlex.quote(loader) +
               ' ' + ' '.join(shlex.quote(v) for v in args))


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('action', choices=['status', 'provider-plan', 'install', 'verify', 'provider-apply'])
    p.add_argument('--signer-image', default='')
    p.add_argument('--confirm', action='store_true')
    p.add_argument('--plan-sha', default='')
    a = p.parse_args()
    if a.action in ('install', 'provider-apply'):
        need(a.confirm and bool(a.signer_image), 'PREVIEW_INSTALL_CONFIRMATION_REQUIRED')
    elif a.action == 'verify':
        need(not a.confirm and bool(a.signer_image), 'PREVIEW_INVALID_OPTIONS')
    else:
        need(not a.confirm and not a.signer_image, 'PREVIEW_INVALID_OPTIONS')
    need(bool(a.plan_sha) == (a.action == 'provider-apply'), 'PREVIEW_PLAN_REQUIRED')
    if a.action == 'provider-plan':
        provider_plan()
    elif a.action == 'provider-apply':
        read_token = getpass.getpass('Cloudflare scoped Tunnel/Zone/DNS READ API token (not saved): ')
        write_token = getpass.getpass('Cloudflare scoped Tunnel/DNS WRITE API token (not saved): ')
        apply_provider(a.plan_sha, a.signer_image, read_token, write_token)
    else:
        local(a.action, a.signer_image)


if __name__ == '__main__':
    try:
        main()
    except (ValueError, RuntimeError, OSError) as e:
        print('PREVIEW_ORIGIN_BLOCKED=' + (str(e) if re.fullmatch(r'[A-Z][A-Z0-9_]{2,100}', str(e)) else type(e).__name__), file=sys.stderr)
        sys.exit(1)
