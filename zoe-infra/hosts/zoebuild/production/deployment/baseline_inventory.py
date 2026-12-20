"""Read-only discovery of the currently running application image identities."""
import base64
import binascii
import hmac
import json
import os
import re
import socket
import subprocess
import sys

D = ['/usr/bin/docker', '--host', 'unix:///var/run/docker.sock']
NAMES = ('zoebuild-web-zoebuild-1', 'zoebuild-web-zoebuild-generation-worker-1', 'zoebuild-web-zoebuild-private-authority-1')
ID = re.compile(r'[a-f0-9]{64}')
IMAGE_ID = re.compile(r'sha256:[a-f0-9]{64}')
REV = re.compile(r'[a-f0-9]{40}')
REF = re.compile(r'ghcr.io/jhector1/zoeskoul-zoebuild@sha256:[a-f0-9]{64}')


def need(ok, code):
    if not ok:
        raise RuntimeError(code)


def inspect(kind, name):
    rows = json.loads(subprocess.check_output(D + [kind, 'inspect', name], stdin=subprocess.DEVNULL, stderr=subprocess.DEVNULL, text=True, timeout=30))
    need(isinstance(rows, list) and len(rows) == 1, 'BASELINE_INSPECT_CARDINALITY')
    return rows[0]


def project_services(manifest):
    return [[name, manifest['SERVICES'][name]['compose_project'], manifest['SERVICES'][name]['compose_service']] for name in NAMES]


# Mirror the current native Fly admission prerequisites, without returning
# tokens, encryption keys, organization identifiers, or provider URLs.
FLY_PATTERNS = {
    'ZOEBUILD_PREVIEW_ORIGIN_PROVIDER': r'(?:fly|cloudflare-pages)',
    'ZOEBUILD_APPLICATION_PREVIEW_ORIGIN': r'https://(?:fly|pages)[.]dev',
    'ZOEBUILD_FLY_ORGANIZATION_ID': r'[1-9][0-9]{0,15}',
    'ZOEBUILD_FLY_ORGANIZATION': r'[a-z0-9][a-z0-9-]{0,62}',
    'ZOEBUILD_FLY_GATEWAY_IMAGE': r'registry[.]fly[.]io/[a-z0-9][a-z0-9-]{0,62}@sha256:[a-f0-9]{64}',
    'ZOEBUILD_FLY_REGION': r'[a-z]{3}',
    'ZOEBUILD_FLY_RECEIVER_ORIGIN': r'https://[a-z0-9]+(?:[.-][a-z0-9]+)+',
    'ZOEBUILD_FLY_MAX_GATEWAYS': r'[1-9][0-9]{0,15}',
    'ZOEBUILD_FLY_READ_TOKEN': r'FlyV1 [!-~]{1,8192}',
    'ZOEBUILD_FLY_WRITE_TOKEN': r'FlyV1 [!-~]{1,8192}',
    'ZOEBUILD_SECRET_MASTER_KEY_B64': r'[A-Za-z0-9+/]+={0,2}',
}


def fly_configuration(raw_env):
    statuses, values = {}, {}
    for key, pattern in FLY_PATTERNS.items():
        matches = [v[len(key)+1:] for v in raw_env if isinstance(v, str) and v.startswith(key+'=')]
        if not matches or matches == ['']:
            statuses[key] = 'missing'; continue
        if len(matches) != 1:
            statuses[key] = 'invalid'; continue
        value = matches[0]
        if key == 'ZOEBUILD_SECRET_MASTER_KEY_B64': value = value.strip()
        valid = bool(re.fullmatch(pattern, value))
        if valid and key in ('ZOEBUILD_FLY_ORGANIZATION_ID', 'ZOEBUILD_FLY_MAX_GATEWAYS'):
            valid = int(value) <= 9007199254740991
        if valid and key == 'ZOEBUILD_SECRET_MASTER_KEY_B64':
            try:
                decoded = base64.b64decode(value.rstrip('=')+'='*(-len(value.rstrip('='))%4), validate=True)
                valid = len(decoded) == 32
            except (ValueError, binascii.Error): valid = False
            if valid: value = base64.b64encode(decoded).decode('ascii')
        statuses[key] = 'valid-format' if valid else 'invalid'
        if valid: values[key] = value
    provider=values.get('ZOEBUILD_PREVIEW_ORIGIN_PROVIDER')
    origin=values.get('ZOEBUILD_APPLICATION_PREVIEW_ORIGIN')
    if provider and origin and origin!={'fly':'https://fly.dev','cloudflare-pages':'https://pages.dev'}[provider]:
        for key in ('ZOEBUILD_PREVIEW_ORIGIN_PROVIDER','ZOEBUILD_APPLICATION_PREVIEW_ORIGIN'):
            statuses[key]='invalid';values.pop(key,None)
    capacity = values.get('ZOEBUILD_FLY_MAX_GATEWAYS')
    return statuses, values, int(capacity) if capacity is not None else None


def fly_parity(web, worker, authority):
    def same(key, *configs):
        values = [v.get(key) for v in configs]
        return 'match' if all(v is not None for v in values) and all(hmac.compare_digest(values[0], v) for v in values[1:]) else 'missing-or-different'
    return {
        'web_worker': {k:same(k, web, worker) for k in FLY_PATTERNS if k not in ('ZOEBUILD_FLY_READ_TOKEN','ZOEBUILD_FLY_WRITE_TOKEN')},
        'vault_key_all_application_services': same('ZOEBUILD_SECRET_MASTER_KEY_B64', web, worker, authority),
        'provider_permissions_verified': False,
    }


def snapshot(name, project, service, get):
    row = get('container', name)
    labels = row['Config']['Labels']
    state = row['State']
    cid, iid = row['Id'], row['Image']
    need(row['Name'] == '/' + name and ID.fullmatch(cid) and IMAGE_ID.fullmatch(iid), 'BASELINE_CONTAINER_IDENTITY:' + name)
    need(labels.get('com.docker.compose.project') == project and labels.get('com.docker.compose.service') == service, 'BASELINE_COMPOSE_IDENTITY:' + name)
    need(type(state['Running']) is bool and isinstance(state['StartedAt'], str), 'BASELINE_CONTAINER_STATE:' + name)
    image = get('image', iid)
    need(image['Id'] == iid, 'BASELINE_IMAGE_IDENTITY:' + name)
    revision = (image['Config'].get('Labels') or {}).get('org.opencontainers.image.revision')
    revision = revision if isinstance(revision, str) and REV.fullmatch(revision) else None
    refs = sorted(set(r for r in (image.get('RepoDigests') or []) if isinstance(r, str) and REF.fullmatch(r)))
    configured = row['Config'].get('Image')
    # Prefer the exact configured digest only if Docker independently confirms it.
    selected = configured if configured in refs else refs[0] if len(refs) == 1 else None
    health = (state.get('Health') or {}).get('Status')
    health = health if health in ('healthy', 'unhealthy', 'starting') else 'not-reported'
    # Only these non-secret operational switches are exposed. Values outside
    # the reviewed vocabulary are reported as invalid, never emitted verbatim.
    raw_env = row['Config'].get('Env') or []
    def flag(key, true, false):
        values = [v[len(key)+1:] for v in raw_env if isinstance(v, str) and v.startswith(key+'=')]
        if not values:return 'missing'
        if len(values)!=1:return 'invalid'
        return 'enabled' if values[0]==true else 'disabled' if values[0]==false else 'invalid'
    flags = {key:flag(key,yes,no) for key,yes,no in (
        ('ZOEBUILD_MULTIPART_CUSTOMER_UPLOAD','1','0'),
        ('ZOEBUILD_MANAGED_REPLACEMENT','1','0'),
        ('ZOEBUILD_PUBLISH_ENABLED','true','false'),
        ('ZOEBUILD_HOSTED_FENCED_PRODUCTION','1','0'),
        ('ZOEBUILD_HOSTED_PRODUCTION_HTTPS_READY','1','0'))}
    fly_status, fly_values, capacity = fly_configuration(raw_env)
    provider=fly_values.get('ZOEBUILD_PREVIEW_ORIGIN_PROVIDER')
    expected_origin={'fly':'https://fly.dev','cloudflare-pages':'https://pages.dev'}.get(provider)
    provider=provider if expected_origin and fly_values.get('ZOEBUILD_APPLICATION_PREVIEW_ORIGIN')==expected_origin else None
    pages={}
    for key,pattern in (('ZOEBUILD_PAGES_ACCOUNT_ID',r'[a-f0-9]{32}'),('ZOEBUILD_PAGES_MAX_PROJECTS',r'(?:[1-9]|[1-9][0-9]|100)')):
        matches=[v[len(key)+1:] for v in raw_env if isinstance(v,str) and v.startswith(key+'=')]
        pages[key]='missing' if not matches or matches==[''] else 'valid-format' if len(matches)==1 and re.fullmatch(pattern,matches[0]) else 'invalid'
    return ({'service':name, 'container_id':cid, 'image_id':iid, 'revision':revision, 'repo_digests':refs, 'confirmed_image':selected, 'running':state['Running'], 'health':health, 'feature_switches':flags, 'fly_configuration':fly_status, 'fly_capacity':capacity, 'preview_provider':provider, 'pages_configuration':pages}, state['StartedAt'], fly_values)


def collect(services, get=inspect):
    need(isinstance(services, list) and all(isinstance(x, list) and len(x) == 3 for x in services) and tuple(x[0] for x in services) == NAMES, 'BASELINE_SERVICE_SCOPE')
    need(all(x[1] == 'zoebuild-web' and x[2] == x[0][len('zoebuild-web-'):-2] for x in services), 'BASELINE_SERVICE_TOPOLOGY')
    before = [snapshot(*s, get) for s in services]
    after = [snapshot(*s, get) for s in services]
    need(before == after, 'BASELINE_CHANGED_DURING_INSPECTION')
    rows = [r for r, _, _ in before]
    rows[0]['fly_configuration_parity'] = fly_parity(*(v for _, _, v in before))
    common = {(r['revision'], r['confirmed_image'], r['image_id']) for r in rows}
    exact = next(iter(common)) if len(common) == 1 and all(r['running'] for r in rows) else (None, None, None)
    return rows, (exact[0], exact[1]) if exact[0] and exact[1] else None


def main(host, services_json):
    need(os.geteuid() == 0 and socket.gethostname() == host, 'BASELINE_HOST_IDENTITY')
    rows, common = collect(json.loads(services_json))
    for row in rows:
        print('BASELINE_SERVICE=' + json.dumps(row, sort_keys=True), flush=True)
    if common:
        print('CURRENT_RELEASE_SHA=' + common[0], flush=True)
        print('CURRENT_APP_IMAGE=' + common[1], flush=True)
        print('BASELINE_COMMON_APP_IDENTITY=YES', flush=True)
    else:
        print('BASELINE_COMMON_APP_IDENTITY=NO', flush=True)
    print('BASELINE_STATUS=COLLECTED (identity inventory only; not release approval)', flush=True)
    print('PRODUCTION_MUTATED=NO', flush=True)


def selftest():
    import copy
    services = [[n, 'zoebuild-web', n[len('zoebuild-web-'):-2]] for n in NAMES]
    iid = 'sha256:' + 'a'*64
    ref = 'ghcr.io/jhector1/zoeskoul-zoebuild@sha256:' + 'b'*64
    revision = 'c'*40
    image = {'Id':iid, 'Config':{'Labels':{'org.opencontainers.image.revision':revision}, 'Env':['SECRET=DO_NOT_PRINT']}, 'RepoDigests':[ref]}
    containers = {n:{'Name':'/'+n, 'Id':str(i+1)*64, 'Image':iid, 'State':{'Running':True, 'StartedAt':'start', 'Health':{'Status':'healthy'}}, 'Config':{'Image':ref,'Labels':{'com.docker.compose.project':p,'com.docker.compose.service':s},'Env':['SECRET=DO_NOT_PRINT']}} for i,(n,p,s) in enumerate(services)}
    def get(kind, name):
        return copy.deepcopy(image if kind == 'image' else containers[name])
    rows, common = collect(services,get)
    assert common == (revision,ref) and len(rows) == 3 and 'DO_NOT_PRINT' not in json.dumps(rows)
    containers[NAMES[0]]['Config']['Env'] += ['ZOEBUILD_MULTIPART_CUSTOMER_UPLOAD=1','ZOEBUILD_MANAGED_REPLACEMENT=DO_NOT_PRINT','ZOEBUILD_PUBLISH_ENABLED=false']
    flags=collect(services,get)[0][0]['feature_switches']
    assert flags['ZOEBUILD_MULTIPART_CUSTOMER_UPLOAD']=='enabled' and flags['ZOEBUILD_MANAGED_REPLACEMENT']=='invalid' and flags['ZOEBUILD_PUBLISH_ENABLED']=='disabled'
    assert flags['ZOEBUILD_HOSTED_FENCED_PRODUCTION']=='missing' and 'DO_NOT_PRINT' not in json.dumps(collect(services,get)[0])
    import base64
    key=base64.b64encode(b'x'*32).decode('ascii')
    fixture_env=['ZOEBUILD_FLY_MAX_GATEWAYS=7','ZOEBUILD_FLY_ORGANIZATION_ID=123','ZOEBUILD_FLY_READ_TOKEN=FlyV1 DO_NOT_PRINT','ZOEBUILD_SECRET_MASTER_KEY_B64='+key]
    for name in NAMES: containers[name]['Config']['Env'] += fixture_env
    r=collect(services,get)[0][0]
    assert r['fly_capacity']==7 and r['fly_configuration']['ZOEBUILD_FLY_READ_TOKEN']=='valid-format'
    assert r['fly_configuration_parity']['vault_key_all_application_services']=='match'
    assert 'DO_NOT_PRINT' not in json.dumps(r) and key not in json.dumps(r)
    pages_env=['ZOEBUILD_PREVIEW_ORIGIN_PROVIDER=cloudflare-pages','ZOEBUILD_APPLICATION_PREVIEW_ORIGIN=https://pages.dev','ZOEBUILD_PAGES_ACCOUNT_ID='+'a1'*16,'ZOEBUILD_PAGES_MAX_PROJECTS=90']
    assert fly_configuration(pages_env)[0]['ZOEBUILD_PREVIEW_ORIGIN_PROVIDER']=='valid-format'
    assert fly_configuration(['ZOEBUILD_PREVIEW_ORIGIN_PROVIDER=cloudflare-pages','ZOEBUILD_APPLICATION_PREVIEW_ORIGIN=https://fly.dev'])[0]['ZOEBUILD_PREVIEW_ORIGIN_PROVIDER']=='invalid'
    containers[NAMES[0]]['Config']['Env'] += pages_env
    p=collect(services,get)[0][0]
    assert p['preview_provider']=='cloudflare-pages' and all(v=='valid-format' for v in p['pages_configuration'].values()) and 'a1'*16 not in json.dumps(p)
    del containers[NAMES[0]]['Config']['Env'][-len(pages_env):]
    assert fly_configuration(['ZOEBUILD_FLY_MAX_GATEWAYS=9007199254740992'])[0]['ZOEBUILD_FLY_MAX_GATEWAYS']=='invalid'
    assert fly_configuration(['ZOEBUILD_FLY_MAX_GATEWAYS=1','ZOEBUILD_FLY_MAX_GATEWAYS=2'])[0]['ZOEBUILD_FLY_MAX_GATEWAYS']=='invalid'
    assert fly_configuration(['ZOEBUILD_SECRET_MASTER_KEY_B64=AAAA'])[0]['ZOEBUILD_SECRET_MASTER_KEY_B64']=='invalid'
    containers[NAMES[1]]['Config']['Env'] += ['ZOEBUILD_SECRET_MASTER_KEY_B64='+key]
    assert collect(services,get)[0][0]['fly_configuration_parity']['vault_key_all_application_services']=='missing-or-different'
    containers[NAMES[1]]['Config']['Env'].pop()
    image['RepoDigests'].append(ref[:-64]+'d'*64)
    assert collect(services,get)[1] == (revision,ref)
    containers[NAMES[0]]['Config']['Image'] = 'mutable:tag'
    assert collect(services,get)[1] is None
    containers[NAMES[0]]['Config']['Image'] = ref
    containers[NAMES[0]]['State']['Running'] = False
    assert collect(services,get)[1] is None
    containers[NAMES[0]]['State']['Running'] = True
    # Mixed running revisions/digests must remain observable, not auto-authorized.
    alt = copy.deepcopy(image); alt['Id']='sha256:'+'e'*64; alt['Config']['Labels']['org.opencontainers.image.revision']='f'*40; alt['RepoDigests']=[ref[:-64]+'d'*64]
    containers[NAMES[0]]['Image']=alt['Id']
    def mixed(kind,name):
        return copy.deepcopy(alt) if kind=='image' and name==alt['Id'] else get(kind,name)
    assert collect(services,mixed)[1] is None
    containers[NAMES[0]]['Image']=iid
    def reject(fn, code):
        try:fn()
        except RuntimeError as e:assert str(e).startswith(code)
        else:raise AssertionError(code)
    reject(lambda:collect(services[:2],get),'BASELINE_SERVICE_SCOPE')
    wrong=copy.deepcopy(services);wrong[0][1]='other'
    reject(lambda:collect(wrong,get),'BASELINE_SERVICE_TOPOLOGY')
    containers[NAMES[0]]['Config']['Labels']['com.docker.compose.project']='other'
    reject(lambda:collect(services,get),'BASELINE_COMPOSE_IDENTITY')
    containers[NAMES[0]]['Config']['Labels']['com.docker.compose.project']='zoebuild-web'
    calls=[]
    def drift(kind,name):
        value=get(kind,name)
        if kind=='container' and name==NAMES[0]:
            calls.append(name)
            if len(calls)>1:value['State']['StartedAt']='restarted'
        return value
    reject(lambda:collect(services,drift),'BASELINE_CHANGED_DURING_INSPECTION')
    print('BASELINE_STATUS_SELF_TEST=PASS (identity fixtures, Fly configuration shape/parity and redaction; no host access)')


if __name__ == '__main__':
    try:
        main(*sys.argv[1:])
    except (RuntimeError, subprocess.SubprocessError, OSError, ValueError, KeyError, TypeError, IndexError) as e:
        print('BASELINE_STATUS_BLOCKED=' + (str(e) if isinstance(e, RuntimeError) else type(e).__name__), file=sys.stderr)
        sys.exit(1)
