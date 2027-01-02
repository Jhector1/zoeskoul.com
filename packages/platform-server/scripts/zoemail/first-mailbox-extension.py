#!/usr/bin/env python3
"""Render a signed first-tenant entitlement transaction. Does not connect to DB."""
import argparse
from datetime import datetime, timezone, timedelta
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess

OWNER = 'cmm4e0fzz000004lbjxylgocg'
ADMIN = 'cmm1lyxhq000004l5b2usfqs0'
PROJECT = 'cmy0lkeh400030jp8oxrp67v5'
LIMITS = {'mail_v1_attachment_bytes':3_000_000, 'mail_v1_business_sends':100,
          'mail_v1_history_messages':500, 'mail_v1_provider_connections':1,
          'mail_v1_sync_messages':50}
NAMESPACE = 'zoemail-first-mailbox-extension'

def require(ok):
    if not ok:
        raise ValueError('mailbox extension approval refused')

def unique(items):
    require(len(dict(items)) == len(items))
    return dict(items)

def validate(raw, now):
    require(len(raw) <= 16384)
    d = json.loads(raw, object_pairs_hook=unique)
    require(set(d) == {'kind','owner','business','project','administrator','units','expires',
                       'correspondence','paymentGeneration','cluster','originalApprovalSha'})
    require((d['kind'],d['owner'],d['business'],d['project'],d['administrator']) ==
            ('first-mailbox-extension-v1',OWNER,'mail-'+OWNER,PROJECT,ADMIN))
    require(d['correspondence'] is True and type(d['paymentGeneration']) is int and 0<d['paymentGeneration']<=2147483647)
    require(re.fullmatch('[1-9][0-9]{15,19}',d['cluster']) and re.fullmatch('[0-9a-f]{64}',d['originalApprovalSha']))
    require(isinstance(d['units'],dict) and set(d['units'])==set(LIMITS))
    require(all(type(n) is int and 0<n<=LIMITS[k] for k,n in d['units'].items()))
    end=datetime.strptime(d['expires'],'%Y-%m-%dT%H:%M:%SZ').replace(tzinfo=timezone.utc)
    require(now<end<=now+timedelta(days=90))
    return d

def private(path):
    st=path.lstat()
    require(path.is_absolute() and path.resolve()==path and stat.S_ISREG(st.st_mode) and st.st_nlink==1 and st.st_uid==os.geteuid() and not st.st_mode&0o077)

def render(raw, d):
    canonical=json.dumps(d,sort_keys=True,separators=(',',':'))
    require(re.fullmatch(r'[A-Za-z0-9_.,:{}" -]+',canonical))
    sql=Path(__file__).with_suffix('.sql').read_text()
    # Intentionally rollback-only. A reviewed live successor must authorize commit.
    return ("\\set approval '"+canonical+"'\n\\set approval_sha '"+hashlib.sha256(raw).hexdigest()+"'\n"+sql)

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('approval',type=Path)
    p.add_argument('signature',type=Path)
    p.add_argument('output',type=Path)
    a=p.parse_args()
    signers=Path('/etc/zoemail/administrator_signers')
    for path in (a.approval,a.signature,signers):
        private(path)
    raw=a.approval.read_bytes()
    d=validate(raw,datetime.now(timezone.utc))
    subprocess.run(['/usr/bin/ssh-keygen','-Y','verify','-f',str(signers),'-I',ADMIN,'-n',NAMESPACE,'-s',str(a.signature)],input=raw,check=True,capture_output=True,timeout=15)
    fd=os.open(a.output,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
    with os.fdopen(fd,'w') as out:
        out.write(render(raw,d))
    print('SIGNED_MAILBOX_EXTENSION_ROLLBACK_SQL=PREPARED')

if __name__=='__main__':
    main()
