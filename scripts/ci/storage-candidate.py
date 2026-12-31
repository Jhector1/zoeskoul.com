"""Build-images evidence and read-only preparation of an operator manifest."""
import argparse
import json
import os
from pathlib import Path
import re
import runpy
import subprocess
import tempfile

HERE = Path(__file__).resolve().parent
REPO = 'jhector1/zoeskoul.com'
IMAGE = 'ghcr.io/jhector1/zoeskoul-zoestorage@sha256:'
STEPS = ('Verify clean main source', 'Verify isolated ZoeStorage candidate', 'Attach verified ZoeStorage evidence')


def need(ok):
    if not ok:
        raise RuntimeError('Unverified private service candidate')


def receipt(ref, revision, base, run, attempt, hosting=False):
    need(re.fullmatch(re.escape(IMAGE.replace('zoestorage','zoehosting') if hosting else IMAGE)+'[a-f0-9]{64}', ref) and
         re.fullmatch('[a-f0-9]{40}', revision) and re.fullmatch('[a-f0-9]{64}', base)
         and type(run) is int and run > 0 and type(attempt) is int and attempt > 0)
    return dict(ref=ref, revision=revision, base=base, run=run, attempt=attempt,
                platform='linux/amd64', protocol=1, smoke='isolated-pass', branch='main')


def check_image(row, proof, hosting=False):
    cfg = row['Config']
    labels = cfg['Labels']
    need(row['Os']+'/'+row['Architecture']==proof['platform'] and proof['ref'] in row['RepoDigests']
         and cfg['User']=='node' and cfg['Cmd']==['node','--import','tsx','src/main.ts']
         and labels['org.opencontainers.image.revision']==proof['revision']
         and labels['org.zoeskoul.node-base']==proof['base']
         and labels['org.zoeskoul.hosting.protocol' if hosting else 'org.zoeskoul.storage.protocol']=='1'
         and not any(re.search(r'R2_|SECRET|DATABASE_URL|AWS_', x.partition('=')[0]) for x in cfg['Env']))


def smoke(hosting=False):
    env = os.environ
    need(env['GITHUB_REF']=='refs/heads/main' and env['GITHUB_REPOSITORY'].lower()==REPO)
    ref = env['HOSTING_IMAGE' if hosting else 'STORAGE_IMAGE']
    proof = receipt(ref, env['GITHUB_SHA'], env['NODE_BASE_DIGEST'],
                    int(env['GITHUB_RUN_ID']), int(env['GITHUB_RUN_ATTEMPT']),hosting)
    subprocess.run(['docker','pull','--platform=linux/amd64',ref], check=True)
    row, = json.loads(subprocess.check_output(['docker','image','inspect',ref]))
    check_image(row, proof, hosting)
    subprocess.run(['docker','run','--rm','-i','--network=none','--read-only','--cap-drop=ALL',
                    '--security-opt=no-new-privileges','--tmpfs=/tmp:rw,mode=1777,size=32m',
                    '-e','HOME=/tmp/node',ref,'node','--input-type=module','-'],
                   input=(HERE/('hosting-smoke.mjs' if hosting else 'storage-smoke.mjs')).read_bytes(), check=True, timeout=90)
    Path('zoehosting-candidate.json' if hosting else 'zoestorage-candidate.json').write_text(json.dumps(proof,sort_keys=True)+'\n')


def bind(doc, proof, run, jobs, sha, run_id, hosting=False):
    gate = runpy.run_path(str(HERE/'verify-image-build-checks.py'))
    need(gate['candidate_run'](run,sha) and run['id']==run_id and run['head_repository']['full_name'].lower()==REPO)
    name = 'Build zoehosting image' if hosting else 'Build zoestorage image'
    matches=[j for j in jobs if j['name']==name]
    need(len(matches)==1)
    job,=matches
    need(gate['successful_job'](job,name) and all(
        [s['conclusion'] for s in job['steps'] if s['name']==step]==['success'] for step in ([v.replace('ZoeStorage','ZoeHosting') for v in STEPS] if hosting else STEPS)))
    need(proof==receipt(proof['ref'],sha,proof['base'],run_id,run['run_attempt'],hosting))
    if hosting:
        doc['hostingCandidate']=proof
        return doc
    doc['gateway']['services']['zoestorage']['image']=proof['ref']
    doc['candidate']=proof
    return doc


def prepare(args):
    # Download only the exact run attempt. Never accept arbitrary locally edited evidence.
    def api(endpoint):
        return json.loads(subprocess.check_output(['gh','api',f'repos/{REPO}/actions/runs/{args.run}'+endpoint]))
    product='zoehosting' if args.hosting else 'zoestorage'
    run = api('')
    attempt = int(run['run_attempt'])
    jobs = api(f'/attempts/{attempt}/jobs?per_page=100')
    need(jobs['total_count']==len(jobs['jobs']) and re.fullmatch('[a-f0-9]{40}',args.sha))
    with tempfile.TemporaryDirectory() as folder:
        subprocess.run(['gh','run','download',str(args.run),'--repo',REPO,'--dir',folder,
                        '--name',f'{product}-{args.sha}-{attempt}'], check=True)
        proof = json.loads((Path(folder)/f'{product}-candidate.json').read_bytes())
    doc = bind(json.loads(args.draft.read_bytes()),proof,run,jobs['jobs'],args.sha,args.run,args.hosting)
    with os.fdopen(os.open(args.output,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600),'w') as f:
        json.dump(doc,f,sort_keys=True,indent=2)


if __name__=='__main__':
    p = argparse.ArgumentParser()
    sub = p.add_subparsers(dest='command',required=True)
    sub.add_parser('smoke').add_argument('--hosting',action='store_true')
    prep = sub.add_parser('prepare')
    prep.add_argument('--hosting',action='store_true')
    prep.add_argument('run',type=int)
    prep.add_argument('sha')
    prep.add_argument('draft',type=Path)
    prep.add_argument('output',type=Path)
    args=p.parse_args()
    smoke(args.hosting) if args.command=='smoke' else prepare(args)
