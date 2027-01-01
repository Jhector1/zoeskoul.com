"""Export a deterministic, credential-free controller archive from clean main."""
import argparse
import gzip
import hashlib
import io
import json
from pathlib import Path
import subprocess
import tarfile
import tempfile

ROOT=Path(__file__).resolve().parents[2]
ENTRY='zoe-infra/hosts/zoebuild/deploy.sh'
PATHS=[ENTRY,'zoe-infra/hosts/zoebuild/production','zoe-infra/production',
       *['zoe-infra/hosts/'+s for s in ('zoeai','zoestorage','zoehosting','web','runner')],
       'packages/db/prisma/migrations','packages/db/prisma/schema.prisma',
       'scripts/zoeai/grants.sql','scripts/zoeai/preflight.sql','scripts/zoehosting/grants.sql',
       'scripts/zoestorage/grants.sql','scripts/zoestorage/inventory.sql']


def git(*args):
    return subprocess.check_output(['git',*args],cwd=ROOT)


def clean_main():
    if git('branch','--show-current').strip()!=b'main' or git('status','--porcelain','-uall'):
        raise SystemExit('A clean main worktree is required')
    return git('rev-parse','--verify','refs/heads/main^{commit}').decode().strip()


def sums(files):
    return ''.join(hashlib.sha256(data).hexdigest()+'  '+name+'\n'
                   for name,data in sorted(files.items())).encode()


def export(revision):
    blobs={}
    executable=set()
    tree=git('archive','--format=tar',revision,'--',*PATHS)
    with tarfile.open(fileobj=io.BytesIO(tree),mode='r:') as src:
        for item in src:
            if item.isdir():continue
            name=item.name
            path=Path(name)
            if (not item.isfile() or path.is_absolute() or '..' in path.parts or
                path.suffix in {'.key','.pem','.crt','.p12','.env'} or
                (path.name.startswith('.env') and not path.name.endswith('.example'))):
                raise SystemExit('Unsafe release member '+name)
            blobs[name]=src.extractfile(item).read()
            if item.mode&0o111:executable.add(name)
    with tempfile.TemporaryDirectory() as temp:
        for name,data in blobs.items():
            dest=Path(temp)/name
            dest.parent.mkdir(parents=True,exist_ok=True)
            dest.write_bytes(data)
        plan=subprocess.check_output(['bash',ENTRY,'platform','plan','--offline'],cwd=temp)
    spec=json.loads(plan)
    if spec['live_plan'] or spec['activation_authorized']:
        raise SystemExit('Unexpected live approval')
    for pin in {p['revision'] for p in spec['manifest']['images'].values()}:
        git('merge-base','--is-ancestor',pin,revision)
    spec['controller_commit']=revision
    manifest=(json.dumps(spec,sort_keys=True,indent=2)+'\n').encode()
    blobs.update({'REVISION':(revision+'\n').encode(),'activation-manifest.json':manifest})
    blobs['SHA256SUMS']=sums(blobs)
    buffer=io.BytesIO()
    with gzip.GzipFile(fileobj=buffer,mode='wb',filename='',mtime=0,compresslevel=9) as gz:
        with tarfile.open(fileobj=gz,mode='w',format=tarfile.PAX_FORMAT) as tar:
            for name,data in sorted(blobs.items()):
                item=tarfile.TarInfo(name)
                item.mode=0o755 if name in executable else 0o644
                item.size=len(data)
                tar.addfile(item,io.BytesIO(data))
    return {'zoe-platform-'+revision+'.tar.gz':buffer.getvalue(),
            'activation-manifest.json':manifest,
            'image-inventory-v3.tsv':blobs['zoe-infra/production/image-inventory-v3.tsv']}


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('destination',type=Path)
    args=parser.parse_args()
    commit=clean_main()
    files=export(commit)
    if commit!=clean_main():raise SystemExit('Source changed during export')
    checksums=sums(files)
    args.destination.mkdir(parents=True,exist_ok=False)
    for path,data in dict(files,SHA256SUMS=checksums).items():
        (args.destination/path).write_bytes(data)
    print(checksums.decode(),end='')
