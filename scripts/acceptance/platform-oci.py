"""Prepare and verify the exact public GHCR images for disconnected Linux/amd64 staging."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import sys
import tempfile
import tarfile
import io
import time
import urllib.request

ROOT=Path(__file__).resolve().parents[2]
sys.path.insert(0,str(ROOT/'zoe-infra/hosts/zoebuild/production/deployment'))
from platform_manifest import manifest

class Redirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,req,fp,code,msg,headers,url):
        if not url.startswith('https://'):raise ValueError('Insecure registry redirect')
        nxt=super().redirect_request(req,fp,code,msg,headers,url)
        if nxt:nxt.remove_header('Authorization')
        return nxt

def require(ok,msg):
    if not ok:raise ValueError(msg)


def filename(cache,digest):
    require(re.fullmatch('sha256:[a-f0-9]{64}',digest),'Invalid digest')
    return cache/'blobs'/'sha256'/digest[7:]


def verify(path,digest,size=None):
    require(path.is_file() and not path.is_symlink() and
            (size is None or path.stat().st_size==size),'Missing or incomplete blob')
    with path.open('rb') as src:
        require(hashlib.file_digest(src,'sha256').hexdigest()==digest[7:],'Content digest mismatch')


def get(cache,repo,desc,kind,offline):
    digest=desc['digest']
    size=desc.get('size')
    path=filename(cache,digest)
    if path.exists() or offline:
        verify(path,digest,size)
        return path
    opener=urllib.request.build_opener(Redirect())
    for attempt in range(4):
        with tempfile.NamedTemporaryFile(dir=cache,delete=False) as tmp:
            part=Path(tmp.name)
            try:
                with opener.open('https://ghcr.io/token?service=ghcr.io&scope=repository:'+repo+':pull',
                                 timeout=30) as auth:
                    token=json.load(auth)['token']
                req=urllib.request.Request('https://ghcr.io/v2/'+repo+'/'+kind+'/'+digest)
                req.add_unredirected_header('Authorization','Bearer '+token)
                if kind=='manifests':
                    req.add_header('Accept',', '.join(['application/vnd.oci.image.'+k+'.v1+json'
                        for k in ['index','manifest']]+['application/vnd.docker.distribution.manifest.v2+json']))
                with opener.open(req,timeout=90) as response:
                    shutil.copyfileobj(response,tmp,1024*1024)
                tmp.flush()
                verify(part,digest,size)
                os.replace(part,path)
                return path
            except (OSError,TimeoutError) as e:
                if attempt==3:raise RuntimeError('Registry unavailable for '+repo+' '+str(getattr(e,'code',type(e).__name__))) from None
                time.sleep(2**attempt)
            finally:
                part.unlink(missing_ok=True)


def index(cache,pin,offline):
    ref=pin['image']
    repo,digest=ref.removeprefix('ghcr.io/').split('@')
    require(re.fullmatch('jhector1/zoeskoul-[a-z-]+',repo),'Image scope')
    root=get(cache,repo,dict(digest=digest),'manifests',offline)
    raw=json.loads(root.read_bytes())
    require(raw['schemaVersion']==2,'Manifest schema')
    image=raw
    if 'manifests' in raw:
        desc,=[m for m in raw['manifests'] if m.get('platform',{}).get('os')=='linux'
              and m['platform']['architecture']=='amd64']
        image=json.loads(get(cache,repo,desc,'manifests',offline).read_bytes())
        for proof in raw['manifests']:
            if proof==desc:continue
            require(proof['platform']['architecture']=='unknown','Unexpected alternate platform')
            data=json.loads(get(cache,repo,proof,'manifests',offline).read_bytes())
            for child in [data['config'],*data['layers']]:get(cache,repo,child,'blobs',offline)
    config=json.loads(get(cache,repo,image['config'],'blobs',offline).read_bytes())
    require((config['os'],config['architecture'])==('linux','amd64'),'Platform mismatch')
    rev=(config['config'].get('Labels') or {}).get('org.opencontainers.image.revision')
    require(rev==pin['revision'],'Revision mismatch for '+repo)
    require(len(config['rootfs']['diff_ids'])==len(image['layers']),'Layer count')
    return repo,dict(mediaType=raw['mediaType'],digest=digest,size=root.stat().st_size,
        annotations={'io.containerd.image.name':ref}),image['layers']


def export(cache,idx,images,output):
    # Keep the original manifest list and attestations. Docker must resolve
    # the published digest, never a rewritten child or a mutable tag.
    with tarfile.open(output,'x',format=tarfile.PAX_FORMAT) as tar:
        seen=set()
        def add(file,raw):
            info=tarfile.TarInfo(file)
            info.size=len(raw)
            tar.addfile(info,io.BytesIO(raw))
        def visit(desc):
            d=desc['digest']
            if d in seen:return
            path=filename(cache,d)
            verify(path,d,desc['size'])
            seen.add(d)
            info=tarfile.TarInfo(str(path.relative_to(cache)))
            info.size=desc['size']
            with path.open('rb') as src:tar.addfile(info,src)
            mt=desc['mediaType']
            if 'manifest' in mt or 'index' in mt:
                doc=json.loads(path.read_bytes())
                if 'manifests' in doc:
                    for child in doc['manifests']:visit(child)
                else:
                    visit(doc['config'])
                    for child in doc['layers']:visit(child)
        manifests=[]
        for name,root in zip(images,idx['manifests']):
            visit(root)
            repo,tag=images[name]['image'].split('@')[0],images[name]['tag']
            manifests.append(dict(root,annotations={'io.containerd.image.name':repo+':'+tag,
                 'org.opencontainers.image.ref.name':tag}))
        add('oci-layout',(cache/'oci-layout').read_bytes())
        add('index.json',json.dumps(dict(idx,manifests=manifests),sort_keys=True).encode())


def main():
    p=argparse.ArgumentParser()
    p.add_argument('cache',type=Path)
    p.add_argument('--offline',action='store_true')
    p.add_argument('--service',action='append')
    p.add_argument('--export',type=Path)
    args=p.parse_args()
    os.umask(0o077)
    cache=args.cache.resolve()
    (cache/'blobs/sha256').mkdir(parents=True,exist_ok=True)
    images=manifest()['images']
    keys=args.service or sorted(images)
    require(set(keys)<=set(images) and len(set(keys))==len(keys),'Unknown or repeated service')
    with ThreadPoolExecutor(max_workers=4) as pool:
        rows=list(pool.map(lambda k:index(cache,images[k],args.offline),keys))
        layers={d['digest']:(repo,d) for repo,_,refs in rows for d in refs}
        print('Verified manifests',len(rows),'unique layers',len(layers),'bytes',sum(d['size'] for _,d in layers.values()),flush=True)
        for i,_ in enumerate(pool.map(lambda v:get(cache,*v,'blobs',args.offline),layers.values())):
            if i%10==0:print('Verified layer',i+1,flush=True)
    layout={'imageLayoutVersion':'1.0.0'}
    idx=dict(schemaVersion=2,mediaType='application/vnd.oci.image.index.v1+json',
             manifests=[m for _,m,_ in rows])
    if args.service:
        require(args.offline and args.export,'Subset requires offline export')
        full=json.loads((cache/'index.json').read_bytes())
        require(all(m in full['manifests'] for m in idx['manifests']),'Unverified selection')
    for file,data in [('oci-layout',layout),('index.json',idx)]:
        if args.service and file=='index.json':continue
        path=cache/file
        if args.offline:require(json.loads(path.read_bytes())==data,'Layout mismatch')
        else:
            tmp=cache/(file+'.new')
            tmp.write_text(json.dumps(data,sort_keys=True))
            os.replace(tmp,path)
    if args.export:export(cache,idx,{k:images[k] for k in keys},args.export)
    print('OCI_LINUX_AMD64_VERIFIED='+str(len(rows)))


if __name__=='__main__':main()
