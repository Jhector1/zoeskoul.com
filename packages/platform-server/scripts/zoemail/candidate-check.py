"""Render only synthetic paths. No daemon, image pulls or real service files."""
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile

root=Path(__file__).resolve().parents[4]
web=root/'zoe-infra/hosts/web'
compose=os.environ['ZOEMAIL_COMPOSE']
assert os.path.isabs(compose)
with tempfile.TemporaryDirectory() as scratch:
    env=dict(PATH=os.environ['PATH'],HOME=scratch,MAIL_PRIVATE_DIR=scratch,MAIL_SOCKET_DIR=scratch,
             MAIL_SIGNATURES=scratch,MAIL_SCANNER_CONFIG=scratch+'/clamd.conf',
             MAIL_IMAGE_SHA256='a'*64,CLAMD_SHA256='b'*64,LISTMONK_SHA256='c'*64)
    args=[compose,'--env-file','/dev/null','-p','zoemail-offline','-f',str(web/'docker-compose.zoemail-candidate.yml'),
          '--profile','*','config','--format','json']
    config=json.loads(subprocess.check_output(args,env=env,timeout=30))
    assert all(n['internal'] for n in config['networks'].values())
    services=config['services']
    assert services['clamd']['network_mode']=='none'
    assert '--passive' in services['listmonk']['command']
    for name,service in services.items():
        assert re.fullmatch(r'[^@]+@sha256:[0-9a-f]{64}',service['image'])
        assert not service.get('ports') and service['profiles'] and service['pull_policy']=='never'
        assert not service.get('privileged') and 'ALL' in service['cap_drop']
        if not name.startswith('zoemail'): continue
        assert service['image']==services['zoemail']['image']
        assert service['user']=='1000:1000' and service['read_only']
        variables=service['environment']
        assert variables['ZOEMAIL_PRODUCTION_ENABLED']=='0' and variables['NODE_ENV']=='production'
        assert not any(k in variables for k in ['AUTH_SECRET','DATABASE_URL','ZOEMAIL_POSTAL','ZOEMAIL_LIST_ENGINES'])
        assert all(v['read_only'] for v in service['volumes'])
        assert not any('zoebuild-' in v['source'] for v in service['volumes'])
        if name!='zoemail':
            assert variables['ZOEMAIL_LANE']==name.removeprefix('zoemail-')
            mounts={v["target"]:v["source"] for v in service["volumes"]}
            assert mounts["/run/private/mail.env"]==scratch+"/"+variables["ZOEMAIL_LANE"]+".env"
            assert ("/home/node/.zoeskoul/secrets/zoemail-r2.json" in mounts)==(variables["ZOEMAIL_LANE"] in ["sync","archive","inventory"])
            assert 'mail_ingress' not in service['networks']
    route=(web/'Caddyfile.zoemail-candidate.fragment').read_text()
    assert 'mail.zoeskoul.com {' in route and 'respond 404' in route
    route="\n".join(line.partition("#")[0] for line in route.splitlines())
    assert not any(x in route for x in ['/api/internal','/api/application','/api/events','/api/*'])
    print('OFFLINE_COMPOSE_AND_ROUTE_POLICY=PASS services='+str(len(services)))
