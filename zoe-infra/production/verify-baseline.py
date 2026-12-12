#!/usr/bin/env python3
"""Read-only source and inventory drift checks; never deploys or prints values."""
import argparse, hashlib, json, pathlib, sys, zipfile
HERE=pathlib.Path(__file__).resolve().parent
ROOT=HERE.parent.parent
BASE=json.loads((HERE/'baseline.json').read_text())

def diff(expected, actual, prefix=''):
    if isinstance(expected,dict) and isinstance(actual,dict):
        for k in sorted(set(expected)|set(actual)):
            path=prefix+'/'+k
            if k not in expected or k not in actual: yield path
            else: yield from diff(expected[k],actual[k],path)
    elif expected!=actual: yield prefix

def check_sources():
    for path,expected in BASE['reconciled_source'].items():
        f=ROOT/path
        if not f.is_file() or f.is_symlink() or hashlib.sha256(f.read_bytes()).hexdigest()!=expected:
            print('SOURCE_DRIFT='+path);return False
    print('PROD9B_SOURCE_PARITY=PASS');return True

def check_inventory(path):
    ok=True
    with zipfile.ZipFile(path) as z:
        for role,expected in BASE['roles'].items():
            with z.open(role+'.json') as f: d=json.load(f)
            if d.get('schema')!=1 or d.get('role')!=role or d.get('errors')!=[]:
                print('INVENTORY_INVALID='+role);ok=False;continue
            # Project only baseline fields; detect added/missing service and file keys.
            svkeys=next(iter(expected['services'].values())).keys()
            fields=['exists','regular','symlink','mode','uid','gid','assignment_keys','services']
            actual={'services':{n:{k:s[k] for k in svkeys if k in s} for n,s in d['services'].items()},'network_metadata':d['network_metadata'],'files':{f['path']:{k:f[k] for k in fields if k in f} for f in d['files']}}
            for k in ('shared_configuration_matches','secret_file_in_container'):
                if k in d:actual[k]=d[k]
            if 'execution_pools' in d:actual['execution_pools']={uid:{'reachable':v['reachable']} for uid,v in d['execution_pools'].items()}
            for key in diff(expected,actual,role):
                print('INVENTORY_DRIFT='+key);ok=False
    print('PROD9B_INVENTORY_PARITY='+('PASS' if ok else 'FAIL'))
    return ok

def main():
    p=argparse.ArgumentParser();p.add_argument('--inventory',type=pathlib.Path);args=p.parse_args()
    ok=check_sources()
    if args.inventory:ok=check_inventory(args.inventory) and ok
    return 0 if ok else 1
if __name__=='__main__':
    try:sys.exit(main())
    except Exception:print('STOP: inventory or source check failed; details withheld',file=sys.stderr);sys.exit(1)
