"""Read published-run evidence only. Never submit, rebuild or approve."""
import csv
import json
import re
import subprocess
from pathlib import Path

ROOT=Path(__file__).resolve().parents[2]
REPO='Jhector1/zoeskoul.com'


def gh(*args):
    return subprocess.check_output(['gh',*args],cwd=ROOT,timeout=210)


def main():
    with (ROOT/'zoe-infra/production/image-inventory-v3.tsv').open() as f:
        rows=list(csv.DictReader(f,delimiter='\t'))
    results=[]
    for run in sorted({r['run'] for r in rows}):
        if not run.isdecimal():raise ValueError('Invalid run')
        info=json.loads(gh('api','repos/'+REPO+'/actions/runs/'+run))
        pins=[r for r in rows if r['run']==run]
        if (info['head_branch']!='main' or info['conclusion']!='success' or
            {r['revision'] for r in pins}!={info['head_sha']} or info['head_repository']['full_name'].lower()!=REPO.lower()):
            raise ValueError('Published run mismatch')
        log=gh('run','view',run,'-R',REPO,'--log','--attempt',str(info['run_attempt'])).decode(errors='replace')
        messages=[s.split('\t',2)[-1].split(' ',1)[-1].strip() for s in log.splitlines()]
        passed=sorted({s for s in messages if re.fullmatch('[A-Z][A-Z0-9_]+=(?:[0-9]+/[0-9]+_)?PASS',s)})
        result=dict(url=info['html_url'],revision=info['head_sha'],attempt=info['run_attempt'],
                    digestInLog={p['service']:p['image'].split('@')[1] in log for p in pins},
                    markers=passed)
        results.append(result)
        print(json.dumps(result,sort_keys=True),flush=True)
    if not all(all(row['digestInLog'].values()) for row in results):
        raise SystemExit('Missing digest evidence in workflow output')


if __name__=='__main__':main()
