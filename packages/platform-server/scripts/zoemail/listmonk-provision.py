"""Installer only. Run inside the passive instance's network namespace."""
import base64
from http.cookiejar import CookieJar
import hashlib
import json
import os
from pathlib import Path
import re
import socket
import sys
import urllib.request as http
import urllib.parse as url

def check(ok):
    if not ok:
        raise RuntimeError('Listmonk installer refused unsafe state')

class LocalRedirect(http.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, target):
        check(url.urlsplit(target)[:2]==url.urlsplit(base)[:2])
        return super().redirect_request(req,fp,code,msg,headers,target)

def api(path,payload=None):
    req=http.Request(base+"/api/"+path,None if payload is None else json.dumps(payload).encode(),
                     {"Content-Type":"application/json","Origin":base,"Referer":base+"/admin/"})
    with client.open(req) as response:
        return json.loads(response.read(1048576))['data']

def denied(endpoint):
    try:
        client.open(endpoint)
    except http.HTTPError as e:
        check(e.code in (401,403))
    else:
        raise RuntimeError("Passive API user exceeded scope")

socket.setdefaulttimeout(8)
os.umask(0o077)
port,role,business=sys.argv[1:]
check(port in ('9000','15541','15542') and re.fullmatch('[a-zA-Z0-9_-]{1,128}',business))
route=hashlib.sha256(business.encode()).hexdigest()[:32]
base='http://127.0.0.1:'+port
live=port=='9000'
out=Path('/etc/zoemail')/route/'listmonk.env' if live else Path('fixture'+port)
profile=dict(tenant=business,database='listmonk_'+route,user="zoemail",
             url='http://listmonk:9000' if live else base,passive=True)
prefix="ZOEMAIL_LIST_ENGINES='"
if out.exists():
    check(not out.is_symlink() and out.stat().st_mode & 0o777 == 0o600)
    raw=out.read_text()
    if live:
        check(raw.startswith(prefix) and raw.endswith("'\n"))
        data=json.loads(raw[len(prefix):-2])[business]
    else:
        data=json.loads(raw)
    token=data.pop('token')
    check(data==profile)
else:
    # A crash after creation leaves a fence. Never rotate or duplicate an unknown identity.
    with out.with_suffix('.pending').open('x') as fence:
        fence.write(route)
    if live:
        import time
        for attempt in range(30):
            try:
                with socket.create_connection(("127.0.0.1",9000),timeout=1):
                    break
            except OSError:
                time.sleep(1)
        else:
            raise RuntimeError("Listmonk unavailable")
    jar=CookieJar()
    client=http.build_opener(http.ProxyHandler({}),LocalRedirect(),http.HTTPCookieProcessor(jar))
    client.open(base+"/admin/login").read(524288)
    fields=dict(username="operator",password=sys.stdin.readline(256).strip() if live else os.environ["LISTMONK_ADMIN_PASSWORD"],next="/admin/",
                nonce=next(x.value for x in jar if x.name=='nonce'))
    client.open(base+"/admin/login",url.urlencode(fields).encode()).close()
    check(any(x.name=="session" for x in jar))
    token=api("users",dict(username="zoemail",type="api",name="ZoeMail projection",status="enabled",user_role_id=int(role)))['password']
check(isinstance(token,str) and 16<=len(token)<=256 and not re.search(r"[':\s$]",token))
client=http.build_opener(http.ProxyHandler({}),LocalRedirect())
client.addheaders=[('Authorization','Basic '+base64.b64encode(('zoemail:'+token).encode()).decode())]
check(api("lists") is not None)
denied(base+'/api/users')
if port=="15542":
    denied('http://127.0.0.1:15541/api/lists')
    print("LISTMONK_API_ISOLATION=PASS")
if not out.exists():
    profile['token']=token
    with out.open('x') as f:
        f.write(prefix+json.dumps({business:profile})+"'\n" if live else json.dumps(profile))
        f.flush()
        os.fsync(f.fileno())
        if live:
            os.fchown(f.fileno(),1000,1000)
    out.with_suffix('.pending').unlink()
