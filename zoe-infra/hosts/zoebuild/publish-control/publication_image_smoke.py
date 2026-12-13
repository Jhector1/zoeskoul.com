"""Synthetic artifact and isolated image smoke for CI only."""
import argparse
import base64
import hashlib
import json
from pathlib import Path
import tempfile
import uuid
from publication_runtime import (docker, sha, validate_bundle, materialize, command, container_options, verify_container, inspect, smoke, fetch, require, cleanup_dist, LABEL, HTTP_PROGRAM, unique_json)

def fixture():
    png=base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jP8sAAAAASUVORK5CYII=")
    files={"client/assets/app.css":b"body{color:green}","client/assets/app.js":b"console.log('pilot')", "client/images/pilot.png":png,
           "server/server.js":b'''export default {fetch(request){if(new URL(request.url).pathname==='/api/health')return Response.json({ok:true});return new Response('<!doctype html><html><head><link rel="stylesheet" href="/assets/app.css"></head><body><img src="/images/pilot.png"><script src="/assets/app.js"></script>pilot SSR</body></html>',{headers:{'content-type':'text/html; charset=utf-8'}})}}'''}
    return encode_fixture(files), files

def encode_fixture(files):
    digest=hashlib.sha256()
    items=[]
    for p,data in sorted(files.items()):
        digest.update(p.encode());digest.update(b"\0");digest.update(data);digest.update(b"\0")
        items.append({"path":p,"encoding":"base64","data":base64.b64encode(data).decode()})
    return json.dumps({"kind":"node-server-bundle-v1","buildProjectId":"pilot-fixture","sourceVersion":1,"snapshotSha256":"a"*64,"runtimeDependencies":{"format":"zoebuild-dependency-tree-v1","layerKey":"b"*64,"runtimeImageId":"sha256:"+"c"*64,"packageSha256":"d"*64,"lockSha256":"e"*64,"snapshotSha256":"a"*64,"artifactSha256":digest.hexdigest(),"treeSha256":"f"*64,"treeBytes":1,"treeEntries":1},"artifact":{"type":"node-server-bundle","serverOutputPath":"dist/server","assetsOutputPath":"dist/client","entrypoint":"server.js","sha256":digest.hexdigest(),"totalBytes":sum(map(len,files.values())),"files":items}},separators=(",",":")).encode()

def fixture_failure_diagnostics(d,name):
    # Only called for image-smoke's built-in synthetic fixture. Never log
    # arbitrary deployed customer bundles, HTTP bodies or container env.
    try:
        info=inspect(d,name)
        if not info:
            print("FIXTURE_CONTAINER=NOT_FOUND",flush=True)
            return
        state=info["State"]
        print("FIXTURE_STATE="+json.dumps({k:state.get(k) for k in ("Status","Running","ExitCode","OOMKilled","Error","Restarting")}),flush=True)
        logs=command(d+["logs","--tail","80",name],timeout=10,check=False)
        print("FIXTURE_STARTUP_LOG_BEGIN",flush=True)
        for line in (logs.stdout+logs.stderr)[-16000:].decode("utf-8","replace").splitlines():
            print("FIXTURE_LOG | "+line,flush=True)
        print("FIXTURE_STARTUP_LOG_END",flush=True)
        if state.get("Running"):
            probe=command(d+["exec",name,"node","-e",HTTP_PROGRAM,"GET","/","text/html"],timeout=15,check=False)
            print("FIXTURE_HTTP_EXEC_EXIT="+str(probe.returncode),flush=True)
            if probe.returncode:
                for line in probe.stderr[-4000:].decode("utf-8","replace").splitlines():
                    print("FIXTURE_PROBE | "+line,flush=True)
            else:
                try:
                    data=unique_json(probe.stdout)
                    print("FIXTURE_HTTP_STATUS="+str(data.get("status")),flush=True)
                    print("FIXTURE_HTTP_CONTENT_TYPE="+str(data.get("contentType"))[:200],flush=True)
                except Exception:
                    print("FIXTURE_HTTP_RESPONSE_INVALID",flush=True)
    except Exception as exc:
        print("FIXTURE_DIAGNOSTICS_FAILED="+type(exc).__name__,flush=True)

def image_smoke(image):
    d=docker();raw,files=fixture();digest=sha(raw);validate_bundle(raw,digest)
    name="zoebuild-publish-smoke-"+uuid.uuid4().hex[:20]
    directory=Path(tempfile.mkdtemp(prefix="zoebuild-pilot-smoke-"));dist=directory/"dist"
    try:
        materialize(dist,files)
        image_id=json.loads(command(d+["image","inspect",image]).stdout)[0]["Id"]
        command(d+container_options(name,image,dist,digest),timeout=60)
        verify_container(inspect(d,name),dist,digest,image_id,False)
        smoke(d,name,files,fixture_diagnostics=True)
        status,mime,_,body=fetch(d,name,"/api/health")
        require(status==200 and mime.startswith("application/json") and json.loads(body)=={"ok":True},"Dynamic Node health failed")
        print("REAL_NODE_IMAGE_SMOKE=PASS")
    except Exception:
        fixture_failure_diagnostics(d,name)
        raise
    finally:
        info=inspect(d,name)
        if info and info.get("Config",{}).get("Labels",{}).get(LABEL+".object")==digest:command(d+["rm","-f",name])
        cleanup_dist(directory)

if __name__ == '__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--image',required=True)
    image_smoke(p.parse_args().image)
