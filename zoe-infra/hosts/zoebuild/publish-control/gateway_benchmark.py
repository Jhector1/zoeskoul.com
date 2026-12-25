"""Opt-in Linux benchmark. Use a disposable rootless daemon with the pinned
image loaded, and PYTHONPATH pointing first at the unpacked controller."""
import concurrent.futures
import hashlib
import json
import math
import os
import hmac
import resource
import subprocess
import threading
import time
from unittest.mock import patch

import gateway_delivery_test as suite
import production_runtime as runtime
import publication_runtime as core
import production_route_grants as grants

IMAGE='ghcr.io/jhector1/zoeskoul-publish-pilot@sha256:d4f5c591be7be076680531af230e7f6796020839a2c29aeb5264f34809d85d1d'
REV='5dd9e63ca9029ba8239108305796a7c677faa2ba'


def run(case):
    f=case.f
    case.bound.stop()
    policy=dict(image=IMAGE,revision=REV,hostname='test',maxCandidates=3,publicDomain=f.domain)
    runtime.write_admission(f.root,f.entry)
    read=patch.object(runtime,'read_config',new=lambda:runtime.load_admissions(policy,f.home))
    read.start()
    case.addCleanup(read.stop)
    f.routes.edge_key=b'a'*64
    docker=runtime.docker(os.getuid())
    iid=core.verify_image(docker,IMAGE,REV,production=True)
    digest=f.grant['objectSha256']
    name=core.deployment_name(digest)
    origin='https://alpha.fixture.app'
    modules=case.release/'node_modules'
    modules.mkdir()
    modules.chmod(0o555)
    receipt=dict(runtimeKind='node-server-bundle-v1',projectId=f.project,sourceVersion=1,
                 artifactSha256=f.grant['artifactHash'],objectSha256=digest,snapshotSha256=f.entry['snapshotSha256'],
                 image=IMAGE,revision=REV,imageId=iid,container=name,hostedOrigin=origin)
    path=case.release/'receipt.json'
    path.write_text(json.dumps(receipt))
    path.chmod(0o600)
    cid=core.command(docker+core.container_options(name,IMAGE,case.release/'dist',digest,True,modules,origin)).stdout.decode().strip()
    case.addCleanup(core.command,docker+['rm','-f',cid])
    stop=threading.Event()
    def renew():
        while not stop.wait(2):
            now=time.time_ns()//1000000
            grants.install(f.root,f.entry,{**f.grant,'issuedAtMs':now,'expiresAtMs':now+10000})
    renewal=threading.Thread(target=renew,daemon=True)
    renewal.start()
    case.addCleanup(stop.set)
    time.sleep(1)
    print('controller',core.__file__,flush=True)
    assert suite.get(case.server,'/api/health')[2]==b'{"dynamic":true}'
    for path,data in suite.ASSETS.items():
        result=suite.get(case.server,path)
        assert result[0]==200 and result[2]==data,(result[0],path)
    # Confirm byte serving on the pinned runtime, including a cache hit,
    # conditional revalidation and range delivery across both domain forms.
    for path,data in suite.ASSETS.items():
        tag=suite.get(case.server,path,'HEAD')[1]['ETag']
        assert suite.get(case.server,path,host='www.customer.com',Range='bytes=1-12')[2]==data[1:13]
        assert suite.get(case.server,path,**{'If-None-Match':tag})[0]==304
    print('REAL_RELAY_AND_ASSET_VALIDATORS=PASS',flush=True)
    for width in (4,8,16,32):
        server=case.listen(width)
        for batch in (8,16,32):
            measure(server,width,batch)


def cpu():
    return sum(usage.ru_utime+usage.ru_stime for usage in
               (resource.getrusage(resource.RUSAGE_SELF),resource.getrusage(resource.RUSAGE_CHILDREN)))


def measure(server,width,batch):
    # Reaped Docker CLI children are included in CPU. RSS is the Python
    # process (including loopback clients), not the daemon or runtime.
    lock=threading.Lock()
    counts=dict(live=0,peak=0,total=0,execs=0)
    execute=subprocess.run
    def counted(argv,*args,**kwargs):
        with lock:
            counts['live']+=1
            counts['peak']=max(counts['live'],counts['peak'])
            counts['total']+=1
            counts['execs']+=int('exec' in argv)
        try:return execute(argv,*args,**kwargs)
        finally:
            with lock:counts['live']-=1
    barrier=threading.Barrier(batch)
    def one(i):
        path,data=list(suite.ASSETS.items())[i%4]
        host='alpha.fixture.app' if (i//4)%2 else 'www.customer.com'
        barrier.wait(10)
        start=time.perf_counter()
        try:
            edge='publish-origin.fixture.app'
            stamp=str(int(time.time()))
            msg=suite.prod.edge_message(edge,host,'GET',path,stamp,False)
            proof=hmac.new(b'a'*64,msg,hashlib.sha256).hexdigest()
            status,headers,body=suite.get(server,path,host=edge,**{
                suite.prod.EDGE_HOST:host,suite.prod.EDGE_TIME:stamp,suite.prod.EDGE_PROOF:proof})
            ok=status==200 and body==data and headers['Content-Type']==suite.MIMES[i%4]
        except OSError:ok=False
        return (time.perf_counter()-start)*1000,ok
    with patch.object(subprocess,'run',counted), concurrent.futures.ThreadPoolExecutor(batch) as pool:
        initial=cpu()
        start=time.perf_counter()
        results=[]
        for _ in range(3):results.extend(pool.map(one,range(batch)))
        elapsed=time.perf_counter()-start
        cpu_used=cpu()-initial
    values=sorted(x for x,ok in results)
    print(json.dumps(dict(width=width,batch=batch,n=len(results),rps=round(len(results)/elapsed,1),
        cpu_pct=round(100*cpu_used/elapsed,1),rss_kib=resource.getrusage(resource.RUSAGE_SELF).ru_maxrss,
        latency_ms=[round(values[math.ceil(len(values)*q)-1],1) for q in (.5,.95,.99)],
        errors=sum(not ok for x,ok in results),**counts)),flush=True)
    assert counts['execs']==0 and all(ok for x,ok in results)


if __name__=='__main__':
    case=suite.Delivery()
    try:
        case.setUp()
        run(case)
    finally:case.doCleanups()
