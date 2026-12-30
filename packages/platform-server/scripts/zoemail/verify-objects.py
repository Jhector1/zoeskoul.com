"""Offline paired recovery check. Requires an isolated directory populated by the backup reader.
Input is JSONL from object-manifest.sql. Files are named by SHA256 of the immutable key.
"""
import argparse
import hashlib
import json
import re
from pathlib import Path

LIMITS = {'message':4194304, 'media':1000000, 'campaign-artifact':2000000, 'form-upload':500000}
KINDS = {'letter':'message','submission':'message','upload':'form-upload','publication':'media','delivery':'campaign-artifact'}

def sha(data):
    return hashlib.sha256(data).hexdigest()

def require(condition):
    if not condition:
        raise ValueError('Invalid recovery evidence')

def verify(manifest, directory, namespace, fixture=False):
    require(re.fullmatch(r'[0-9a-f]{32}/zoemail-r2(-[a-z0-9]+)*',namespace))
    keys, refs = set(), set()
    with manifest.open('rb') as stream:
        for line in stream:
            row=json.loads(line)
            kind,key=row['kind'],row['objectKey']
            require(key not in keys and row['namespace']==namespace and kind in LIMITS)
            require(key=='mail-private/v1/'+sha(row['tenantId'].encode())+'/'+kind+'/'+row['sha256'])
            require(row['verifiedAt'] and 0 < row['byteLength'] <= LIMITS[kind])
            path=directory/sha(key.encode())
            require(not path.is_symlink() and path.is_file())
            with path.open('rb') as f:
                raw=f.read(LIMITS[kind]+1)
            require(len(raw)==row['byteLength'] and sha(raw)==row['sha256'])
            keys.add(key)
            for ref in row['references']:
                require(KINDS[ref[0]]==kind)
                refs.add(ref[0])
            if fixture:
                if kind=='media': require(raw.startswith(bytes.fromhex('89504e470d0a1a0a')))
                if kind=='form-upload': require(raw==b'hello')
                if kind=='campaign-artifact': require('Need a quote' in json.loads(raw)['mail']['text'])
                if kind=='message' and row['references']: require(b'Subject: A response' in raw)
    if fixture:
        require(len(keys)==5 and refs >= {'submission','publication','upload','delivery'})
    return len(keys)

if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('manifest',type=Path)
    p.add_argument('directory',type=Path)
    p.add_argument('namespace')
    p.add_argument('--fixture',action='store_true')
    a=p.parse_args()
    try:
        count=verify(a.manifest,a.directory,a.namespace,a.fixture)
    except (ValueError,KeyError,TypeError,OSError,IndexError):
        raise SystemExit('MAIL_PAIRED_OBJECTS=FAIL')
    print('MAIL_PAIRED_OBJECTS=PASS count='+str(count))
