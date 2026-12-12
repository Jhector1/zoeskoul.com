#!/usr/bin/env python3
"""Operator-only private publication pilot. No public HTTP listener or editor lease."""
import argparse
import base64
import hashlib
import http.server
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import tempfile
import threading
import time
import unittest
import uuid

from dependency_transfer import receive_tree, verify_tree, identity as file_identity

HEX = re.compile(r"[a-f0-9]{64}\Z")
ID = re.compile(r"[A-Za-z0-9_-]{4,128}\Z")
PART = re.compile(r"[A-Za-z0-9_.@+()\[\] -]{1,255}\Z")
IMAGE = re.compile(r"ghcr\.io/jhector1/zoeskoul-publish-pilot@sha256:[a-f0-9]{64}\Z")
MAX_OBJECT = 56 * 1024 * 1024
MAX_FILE = 12 * 1024 * 1024
MAX_TOTAL = 32 * 1024 * 1024
LABEL = "com.zoeskoul.publish-pilot"
PORT = 33105
ROOT = Path.home() / ".zoeskoul" / "publish-pilot"


def require(condition, message):
    if not condition:
        raise ValueError(message)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def unique_json(raw):
    def pairs(items):
        result = {}
        for key, value in items:
            require(key not in result, "Duplicate JSON field")
            result[key] = value
        return result
    return json.loads(raw, object_pairs_hook=pairs)


def validate_bundle(raw, object_sha):
    require(isinstance(raw, bytes) and 0 < len(raw) <= MAX_OBJECT, "Bundle byte limit")
    require(HEX.fullmatch(object_sha) and sha(raw) == object_sha, "Object SHA256 mismatch")
    b = unique_json(raw)
    require(isinstance(b, dict) and set(b) == {"kind","buildProjectId","sourceVersion","snapshotSha256","artifact","runtimeDependencies"}, "Bundle shape")
    require(b["kind"] == "node-server-bundle-v1" and isinstance(b["buildProjectId"], str) and ID.fullmatch(b["buildProjectId"]), "Bundle identity")
    require(type(b["sourceVersion"]) is int and 0 < b["sourceVersion"] <= 2**53-1, "Source revision")
    require(isinstance(b["snapshotSha256"], str) and HEX.fullmatch(b["snapshotSha256"]), "Source fingerprint")
    a = b["artifact"]
    require(isinstance(a, dict) and set(a) == {"type","serverOutputPath","assetsOutputPath","entrypoint","sha256","totalBytes","files"}, "Artifact shape")
    require((a["type"],a["serverOutputPath"],a["assetsOutputPath"],a["entrypoint"]) == ("node-server-bundle","dist/server","dist/client","server.js"), "Artifact kind")
    require(isinstance(a["sha256"],str) and HEX.fullmatch(a["sha256"]), "Artifact digest shape")
    require(type(a["totalBytes"]) is int and 0 < a["totalBytes"] <= MAX_TOTAL, "Artifact byte limit")
    require(isinstance(a["files"],list) and 0 < len(a["files"]) <= 1000, "Artifact file limit")
    files, seen, total, digest = {}, set(), 0, hashlib.sha256()
    for f in a["files"]:
        require(isinstance(f,dict) and set(f)=={"path","encoding","data"}, "File shape")
        p = f["path"]
        require(isinstance(p,str) and len(p)<=1024, "Path length")
        parts=p.split("/")
        require(len(parts)>=2 and parts[0] in ("server","client") and all(PART.fullmatch(x) and x not in (".","..") and not re.match(r"^\.(env|dev\.vars)(\.|$)",x,re.I) for x in parts), "Unsafe artifact path")
        require(p.casefold() not in seen, "Duplicate artifact path")
        seen.add(p.casefold())
        data=f["data"]
        require(f["encoding"]=="base64" and isinstance(data,str) and len(data)<=4*((MAX_FILE+2)//3), "File encoding limit")
        value=base64.b64decode(data,validate=True)
        require(base64.b64encode(value).decode()==data and len(value)<=MAX_FILE, "Noncanonical file bytes")
        total+=len(value)
        require(total<=MAX_TOTAL, "Artifact total limit")
        digest.update(p.encode()); digest.update(b"\0"); digest.update(value); digest.update(b"\0")
        files[p]=value
    # Detect path/file prefix conflicts case-insensitively before materializing anything.
    for p in seen:
        parts=p.split("/")
        require(not any("/".join(parts[:i]) in seen for i in range(1,len(parts))), "Artifact file/directory collision")
    require(total==a["totalBytes"] and digest.hexdigest()==a["sha256"], "Artifact integrity mismatch")
    require(files.get("server/server.js") and any(p.startswith("client/") and v for p,v in files.items()), "Missing server or client artifact")
    require(not any(p in files for p in ("server/wrangler.json", "server/index.js")), "Legacy Worker artifact denied")
    deps=b["runtimeDependencies"]
    require(isinstance(deps,dict) and set(deps)=={"format","layerKey","runtimeImageId","packageSha256","lockSha256","snapshotSha256","artifactSha256","treeSha256","treeBytes","treeEntries"}, "Runtime dependency receipt shape")
    require(deps["format"]=="zoebuild-dependency-tree-v1" and deps["snapshotSha256"]==b["snapshotSha256"] and deps["artifactSha256"]==a["sha256"], "Runtime dependency receipt binding")
    require(all(isinstance(deps[k],str) and HEX.fullmatch(deps[k]) for k in ("layerKey","packageSha256","lockSha256","treeSha256")), "Runtime dependency digest shape")
    require(isinstance(deps["runtimeImageId"],str) and re.fullmatch(r"sha256:[a-f0-9]{64}",deps["runtimeImageId"]), "Runtime dependency image identity")
    require(all(type(deps[k]) is int and 0<deps[k]<=2**53-1 for k in ("treeBytes","treeEntries")), "Runtime dependency size identity")
    return {"projectId":b["buildProjectId"],"sourceVersion":b["sourceVersion"],"snapshotSha256":b["snapshotSha256"],"artifactSha256":a["sha256"],"objectSha256":object_sha,"runtimeDependencies":deps}, files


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


def command(args, timeout=30, check=True, env=None):
    p=subprocess.run(args,stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=timeout,env=env)
    if check and p.returncode:
        # Do not expose generated code, environment values or registry credentials.
        raise RuntimeError(f"Docker operation failed (exit {p.returncode})")
    return p


def docker():
    d=["docker","--host","unix:///var/run/docker.sock"]
    if command(d+["info"],check=False).returncode:
        d=["sudo","-n",*d]
    command(d+["info"])
    return d


def inspect(d,name):
    p=command(d+["container","inspect",name],check=False)
    if p.returncode: return None
    return json.loads(p.stdout)[0]


def verify_image(d,image,revision,production=False):
    info=json.loads(command(d+["image","inspect",image]).stdout)[0]
    require(info["Os"]=="linux" and info["Architecture"]=="amd64", "Image platform mismatch")
    require(info["Config"].get("Labels",{}).get("org.opencontainers.image.revision")==revision, "Image source revision mismatch")
    if production:
        c=info["Config"]
        require(image in (info.get("RepoDigests") or []),"Production image digest mismatch")
        require(c.get("Entrypoint")==["node","--experimental-strip-types","/opt/zoebuild/launch.mjs"] and c.get("User")=="1000:1000" and c.get("WorkingDir")=="/workspace","Production image launcher mismatch")
        require(not any(v.split("=",1)[0] in ("DATABASE_URL","DIRECT_URL","PGPASSWORD","ZOEBUILD_PREVIEW_AUTHORITY_SECRET","ZOEBUILD_HOSTED_APPLICATION_ORIGIN") for v in c.get("Env",[])),"Unexpected production image environment")
    return info["Id"]


def container_options(name, image, dist, digest, restart=False, dependencies=None, hosted_origin=None, database_runtime=None):
    require(dist.is_absolute() and not re.search(r"[,\r\n]",str(dist)),"Unsafe bind path")
    args=["run","-d","--name",name,"--label",f"{LABEL}=true","--label",f"{LABEL}.object={digest}",
          "--network","none","--read-only","--cap-drop","ALL","--security-opt","no-new-privileges=true",
          "--user","1000:1000","--memory","512m","--memory-swap","512m","--cpus","0.75","--pids-limit","96","--init",
          "--tmpfs","/tmp:rw,noexec,nosuid,nodev,size=128m,mode=1777","--log-driver","local","--log-opt","max-size=1m","--log-opt","max-file=2",
          "--mount",f"type=bind,source={dist},target=/workspace/dist,readonly"]
    if dependencies is not None:
        require(dependencies==dist.parent/"node_modules" and dependencies.is_absolute() and not re.search(r"[,\r\n]",str(dependencies)) and dependencies.resolve(strict=True)==dependencies and dependencies.is_dir(),"Unsafe dependency mount")
        args.extend(["--mount",f"type=bind,source={dependencies},target=/workspace/node_modules,readonly"])
    if restart: args.extend(["--restart","unless-stopped"])
    if hosted_origin is not None:
        require(isinstance(hosted_origin,str) and re.fullmatch(r"https://[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.(?:com|net|org|site|app|dev)",hosted_origin),"Invalid hosted origin")
        args.extend(["--pull","never","--env","ZOEBUILD_HOSTED_APPLICATION_ORIGIN="+hosted_origin])
    if database_runtime is not None:
        require(hosted_origin is not None,"Database runtime requires production origin")
        args.extend(database_runtime.app_options())
    return args+[image]


def verify_container(info, dist, digest, image_id, restart, dependencies=None, hosted_origin=None, database_runtime=None):
    require(info is not None and info["State"]["Running"], "Pilot container is not running")
    c,h=info["Config"],info["HostConfig"]
    require(c.get("Labels",{}).get(LABEL)=="true" and c["Labels"].get(LABEL+".object")==digest and info["Image"]==image_id, "Container identity mismatch")
    require(c["User"]=="1000:1000" and h["NetworkMode"]=="none" and h["ReadonlyRootfs"] and not h["Privileged"] and "ALL" in h["CapDrop"] and any(v in ("no-new-privileges:true","no-new-privileges=true","no-new-privileges") for v in h["SecurityOpt"]), "Container isolation mismatch")
    require(h["Memory"]==512*1024**2 and h["MemorySwap"]==h["Memory"] and h["NanoCpus"]==750000000 and h["PidsLimit"]==96 and h["Init"], "Container limits mismatch")
    require(not h.get("PortBindings") and not h.get("Devices") and not h.get("PublishAllPorts"), "Unexpected ports or devices")
    require(h["RestartPolicy"]["Name"]==("unless-stopped" if restart else "no"), "Restart policy mismatch")
    require(h.get("Tmpfs")=={"/tmp":"rw,noexec,nosuid,nodev,size=128m,mode=1777"},"Unexpected tmpfs configuration")
    mounts=[m for m in info["Mounts"] if not (m["Type"]=="tmpfs" and m["Destination"]=="/tmp")]
    expected={"/workspace/dist":dist}
    if dependencies is not None:expected["/workspace/node_modules"]=dependencies
    if database_runtime is not None:expected["/run/zoe-app-db"]=database_runtime.relay
    require(len(mounts)==len(expected) and len({m["Destination"] for m in mounts})==len(expected) and all(m["Type"]=="bind" and m["Destination"] in expected and Path(m["Source"]).resolve()==expected[m["Destination"]].resolve() and not m["RW"] for m in mounts), "Unexpected container mounts")
    if hosted_origin is not None:
        env=c.get("Env",[])
        require([v for v in env if v.startswith("ZOEBUILD_HOSTED_APPLICATION_ORIGIN=")]==["ZOEBUILD_HOSTED_APPLICATION_ORIGIN="+hosted_origin],"Hosted origin mismatch")
        require(not any(v.split("=",1)[0] in ("DIRECT_URL","PGPASSWORD","ZOEBUILD_PREVIEW_AUTHORITY_SECRET") for v in env),"Unadmitted database or authority credential")
        db_env=[v for v in env if v.split("=",1)[0]=="DATABASE_URL"]
        if database_runtime is None:require(not db_env and not h.get("GroupAdd"),"Unadmitted database or authority credential")
        else:
            require(db_env==["DATABASE_URL="+database_runtime.url] and h.get("GroupAdd")==["0"],"Database runtime environment mismatch")
            database_runtime.verify()
    return info


# This trusted program executes inside the sandbox. User code never receives a Docker socket,
# host credentials, cookies or raw request headers. It cannot make host network requests.
HTTP_PROGRAM=r'''const http=require('node:http');const [method,path,accept,origin]=process.argv.slice(1);const max=12*1024*1024;const req=http.request({hostname:'127.0.0.1',port:5173,method,path,headers:{accept,'accept-encoding':'identity',...(origin?{'x-zoebuild-application-origin':origin}:{})}},res=>{let size=0;const chunks=[];res.on('data',c=>{size+=c.length;if(size>max){res.destroy();process.exit(2)}chunks.push(c)});res.on('end',()=>process.stdout.write(JSON.stringify({status:res.statusCode,contentType:res.headers['content-type']||'application/octet-stream',location:res.headers.location||'',body:Buffer.concat(chunks).toString('base64')})));res.on('error',()=>process.exit(2));});req.setTimeout(10000,()=>req.destroy());req.on('error',()=>process.exit(2));req.end();'''


def safe_path(p):
    return isinstance(p,str) and 0<len(p)<=2048 and p.startswith("/") and not p.startswith("//") and not re.search(r"[\\#\x00-\x20\x7f-\uffff]",p)


def fetch(d,name,path,method="GET",accept="*/*",hosted_origin=None):
    require(method in ("GET","HEAD") and safe_path(path), "Invalid request")
    r=unique_json(command(d+["exec",name,"node","-e",HTTP_PROGRAM,method,path,accept]+([hosted_origin] if hosted_origin is not None else []),timeout=15).stdout)
    require(type(r["status"]) is int and 200<=r["status"]<=599, "Response status invalid")
    require(isinstance(r["contentType"],str) and len(r["contentType"])<=200 and not re.search(r"[^\x20-\x7e]",r["contentType"]), "Response content type invalid")
    require(isinstance(r["location"],str) and (not r["location"] or safe_path(r["location"])), "External redirect unsupported in private pilot")
    data=base64.b64decode(r["body"],validate=True)
    require(len(data)<=MAX_FILE, "Response limit")
    return r["status"],r["contentType"],r["location"],data


def smoke(d,name,files,fixture_diagnostics=False,hosted_origin=None):
    def probe(path,accept="*/*"):
        if hosted_origin is None:return fetch(d,name,path,accept=accept)
        return fetch(d,name,path,accept=accept,hosted_origin=hosted_origin)
    deadline=time.monotonic()+60
    last_probe="not attempted"
    while time.monotonic()<deadline:
        try:
            status,mime,_,home=probe("/",accept="text/html")
            has_html=bool(re.search(rb"<html(?:\s|>)",home,re.I))
            has_body=bool(re.search(rb"<body(?:\s|>)",home,re.I))
            if status==200 and mime.lower().startswith("text/html") and has_html and has_body: break
            last_probe=f"HTTP {status}; html={has_html}; body={has_body}; bytes={len(home)}"
        except Exception as exc:
            last_probe=type(exc).__name__
        if fixture_diagnostics:
            info=inspect(d,name)
            if not info or not info["State"]["Running"]:
                print("FIXTURE_LAST_PROBE="+last_probe,flush=True)
                raise RuntimeError("Fixture runtime exited before SSR readiness")
        time.sleep(1)
    else:
        if fixture_diagnostics: print("FIXTURE_LAST_PROBE="+last_probe,flush=True)
        raise RuntimeError("SSR readiness failed")
    checked=[]
    for suffix in (".js",".css"):
        candidates=[p for p in files if p.startswith("client/") and p.endswith(suffix) and (b'"/'+p[7:].encode()+b'"' in home or b"'/"+p[7:].encode()+b"'" in home)]
        require(candidates,"Missing referenced client asset: "+suffix)
        p=candidates[0]
        status,mime,_,data=probe("/"+p[7:])
        require(status==200 and data==files[p],"Client asset integrity mismatch")
        require((suffix==".css" and mime.lower().startswith("text/css")) or (suffix==".js" and re.match(r"^(text|application)/(javascript|ecmascript)(;|$)",mime,re.I)),"Client asset MIME mismatch")
        checked.append(p)
    # Validate a directly referenced image if the site has one. No requirement that
    # unused source assets survive tree shaking.
    images=[p for p in files if p.startswith("client/") and re.search(r"\.(png|jpe?g|webp|gif|svg|avif)$",p,re.I) and (b'"/'+p[7:].encode()+b'"' in home or b"'/"+p[7:].encode()+b"'" in home)]
    if images:
        p=images[0];status,mime,_,data=probe("/"+p[7:])
        require(status==200 and mime.startswith("image/") and data==files[p],"Published image integrity mismatch")
    print("SSR_HTTP=200; CLIENT_JS_CSS=VERIFIED; REFERENCED_IMAGE="+("VERIFIED" if images else "NOT_PRESENT"),flush=True)


def materialize(dist, files):
    dist.mkdir(mode=0o755)
    for p,value in files.items():
        target=dist/p
        target.parent.mkdir(parents=True,exist_ok=True,mode=0o755)
        with target.open("xb") as out:
            out.write(value);out.flush();os.fchmod(out.fileno(),0o444);os.fsync(out.fileno())
    # Persist child entries before parents. No generated process can modify them.
    for directory in sorted([dist,*[p for p in dist.rglob("*") if p.is_dir()]],key=lambda p:len(p.parts),reverse=True):
        directory.chmod(0o555);sync_directory(directory)


def sync_directory(directory):
    fd=os.open(directory,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
    try:os.fsync(fd)
    finally:os.close(fd)


def verify_retained_release(directory, identity, files, receipt):
    """Exact source-bound artifact and dependency bytes, not just healthy HTTP.
    Caller holds the project fence lock and checked the immutable container.
    """
    require(directory.name==identity["objectSha256"] and directory.resolve(strict=True)==directory and directory.is_dir(),"RETAINED_RELEASE_DIRECTORY_INVALID")
    st=directory.lstat()
    require(st.st_uid==os.getuid() and stat.S_IMODE(st.st_mode)==0o700,"RETAINED_RELEASE_NOT_PRIVATE")
    require(isinstance(receipt,dict) and all(receipt.get(k)==v for k,v in identity.items()) and receipt.get("runtimeKind")=="node-server-bundle-v1","RETAINED_RELEASE_RECEIPT_INVALID")
    dist=directory/"dist"
    require(dist.is_dir() and not dist.is_symlink(),"RETAINED_ARTIFACT_MISSING")
    seen=set();expected_dirs={str(p) for name in files for p in Path(name).parents}
    for current,dirs,names in os.walk(dist,followlinks=False):
        here=Path(current);mode=here.lstat()
        require(stat.S_ISDIR(mode.st_mode) and mode.st_uid==os.getuid() and stat.S_IMODE(mode.st_mode)==0o555 and str(here.relative_to(dist)) in expected_dirs,"RETAINED_ARTIFACT_DIRECTORY_INVALID")
        for name in dirs:
            require(not (here/name).is_symlink(),"RETAINED_ARTIFACT_LINK_DENIED")
        for name in names:
            p=here/name;rel=p.relative_to(dist).as_posix();s=p.lstat()
            require(rel in files and stat.S_ISREG(s.st_mode) and s.st_uid==os.getuid() and stat.S_IMODE(s.st_mode)==0o444 and s.st_nlink==1 and s.st_size==len(files[rel]),"RETAINED_ARTIFACT_FILE_INVALID")
            fd=os.open(p,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
            with os.fdopen(fd,"rb") as f:
                require(file_identity(os.fstat(f.fileno()))==file_identity(s) and f.read(s.st_size+1)==files[rel] and file_identity(os.fstat(f.fileno()))==file_identity(s),"RETAINED_ARTIFACT_BYTES_INVALID")
            seen.add(rel)
    require(seen==set(files),"RETAINED_ARTIFACT_FILE_MISSING")
    deps=directory/"node_modules"
    require(deps.is_dir() and not deps.is_symlink(),"RETAINED_DEPENDENCIES_MISSING")
    for current,dirs,names in os.walk(deps,followlinks=False):
        here=Path(current);st=here.lstat()
        require(stat.S_ISDIR(st.st_mode) and st.st_uid==os.getuid() and stat.S_IMODE(st.st_mode)==0o555,"RETAINED_DEPENDENCY_DIRECTORY_INVALID")
        for name in dirs+names:
            st=(here/name).lstat()
            require(st.st_uid==os.getuid() and (stat.S_ISLNK(st.st_mode) or (stat.S_ISDIR(st.st_mode) and stat.S_IMODE(st.st_mode)==0o555) or (stat.S_ISREG(st.st_mode) and st.st_nlink==1 and stat.S_IMODE(st.st_mode)==(0o444|(st.st_mode&0o111)))),"RETAINED_DEPENDENCY_MODE_INVALID")
    verify_tree(deps,identity["runtimeDependencies"])



def dev_host():
    require(os.uname().nodename=="jean-VirtualBox" and os.environ.get("USER")=="jean", "Private pilot is restricted to the verified development VM")
    os.umask(0o077)
    require(not ROOT.is_symlink() and not ROOT.parent.is_symlink(), "Unsafe pilot root")
    ROOT.mkdir(parents=True,exist_ok=True,mode=0o700)
    require(ROOT.stat().st_uid==os.getuid() and ROOT.stat().st_mode&0o077==0,"Pilot root permissions")


def deployment_name(digest):
    require(HEX.fullmatch(digest),"Invalid object digest")
    return "zoebuild-publish-pilot-"+digest[:24]


def cleanup_dist(path):
    if path.exists():
        require(not path.is_symlink(),"Unsafe cleanup root")
        for d,_,_ in os.walk(path,followlinks=False):os.chmod(d,0o700)
        shutil.rmtree(path)


def materialize_verified_release(directory, identity, files, dependency_stream):
    """Private candidate materialization; caller holds project activation lock."""
    require(dependency_stream is not None,"DEPENDENCY_STREAM_REQUIRED")
    require(directory.name==identity["objectSha256"] and directory.is_dir() and not directory.is_symlink() and not any(directory.iterdir()),"Candidate directory identity")
    materialize(directory/"dist",files)
    return receive_tree(directory,identity["runtimeDependencies"],dependency_stream)


def assert_hosting_admission():
    raise RuntimeError("BUILD_STANDALONE_HOSTING_NOT_READY")

def deploy(args):
    assert_hosting_admission()
    dev_host()
    require(IMAGE.fullmatch(args.image) and re.fullmatch(r"[a-f0-9]{40}",args.revision), "Immutable GHCR image and source revision required")
    bundle=Path(args.bundle)
    require(bundle.is_file() and not bundle.is_symlink() and bundle.stat().st_size<=MAX_OBJECT,"Bundle file invalid")
    identity,files=validate_bundle(bundle.read_bytes(),args.sha)
    d=docker(); command(d+["pull",args.image],timeout=300)
    receipt=_prepare_verified_release(d,args.image,args.revision,identity,files,getattr(args,"dependency_stream",None))
    print("PRIVATE_DEPLOYMENT=PASS; PUBLIC_ROUTING=NONE; PRODUCTION_MODIFIED=NO",flush=True)
    print("OBJECT_SHA256="+receipt["objectSha256"]+"\nARTIFACT_SHA256="+receipt["artifactSha256"]+"\nCONTAINER="+receipt["container"])


def _prepare_verified_release(d,image,revision,identity,files,dependency_stream,hosted_origin=None,inspect_container=None,database_runtime=None):
    """Shared trusted materialization. Callers must enforce their own admission.
    No publication pointer is changed here. Production uses a preloaded image.
    """
    require(IMAGE.fullmatch(image) and re.fullmatch(r"[a-f0-9]{40}",revision),"Immutable runtime required")
    inspect_container=inspect if inspect_container is None else inspect_container
    digest=identity["objectSha256"]
    image_id=verify_image(d,image,revision) if hosted_origin is None else verify_image(d,image,revision,production=True)
    directory=ROOT/digest; dist=directory/"dist"; name=deployment_name(digest)
    require(not os.path.lexists(directory) and inspect_container(d,name) is None,"Candidate already exists; reconcile exact candidate")
    directory.mkdir(mode=0o700)
    created=False
    try:
        dependencies=materialize_verified_release(directory,identity,files,dependency_stream)
        receipt={**identity,"runtimeKind":"node-server-bundle-v1","image":image,"imageId":image_id,"revision":revision,"container":name}
        if hosted_origin is not None:receipt["hostedOrigin"]=hosted_origin
        if database_runtime is not None:
            database_runtime.start()
            receipt["databaseRuntime"]=database_runtime.metadata()
        fd=os.open(directory/"receipt.json",os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
        with os.fdopen(fd,"w") as f:
            json.dump(receipt,f,indent=2);f.write("\n");f.flush();os.fsync(f.fileno())
        sync_directory(directory);sync_directory(ROOT)
        if database_runtime is None:args=container_options(name,image,dist,digest,True,dependencies,hosted_origin)
        else:args=container_options(name,image,dist,digest,True,dependencies,hosted_origin,database_runtime)
        if database_runtime is None:command(d+args,timeout=60)
        else:command(d+args,timeout=60,env=database_runtime.app_env())
        created=True
        if database_runtime is None:verify_container(inspect_container(d,name),dist,digest,image_id,True,dependencies,hosted_origin)
        else:verify_container(inspect_container(d,name),dist,digest,image_id,True,dependencies,hosted_origin,database_runtime)
        if hosted_origin is None:smoke(d,name,files)
        else:smoke(d,name,files,hosted_origin=hosted_origin)
        return receipt
    except BaseException:
        # Never remove a pre-existing or ambiguously identified container.
        info=inspect_container(d,name)
        if info and info.get("Config",{}).get("Labels",{}).get(LABEL+".object")==digest and info.get("Image")==image_id:
            command(d+["rm","-f",name]);created=False
        elif created or info:
            raise RuntimeError("Candidate cleanup identity mismatch; retained for operator review")
        if database_runtime is not None:database_runtime.cleanup()
        cleanup_dist(directory)
        raise


def load_deployment(digest):
    assert_hosting_admission()
    dev_host();name=deployment_name(digest);directory=ROOT/digest
    require(directory.is_dir() and not directory.is_symlink(),"Deployment missing")
    fd=os.open(directory/"receipt.json",os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
    with os.fdopen(fd,"rb") as f:
        st=os.fstat(f.fileno());require(stat.S_ISREG(st.st_mode) and st.st_uid==os.getuid() and stat.S_IMODE(st.st_mode)==0o600 and st.st_nlink==1 and st.st_size<=65536,"Unsafe retained receipt")
        receipt=unique_json(f.read(65537))
    require(receipt["objectSha256"]==digest and receipt["container"]==name and IMAGE.fullmatch(receipt["image"]),"Deployment receipt mismatch")
    d=docker();image_id=verify_image(d,receipt["image"],receipt["revision"])
    require(image_id==receipt["imageId"],"Runtime image mismatch")
    dependencies=directory/"node_modules"
    require(dependencies.is_dir() and not dependencies.is_symlink() and isinstance(receipt.get("runtimeDependencies"),dict),"Missing retained dependencies")
    verify_container(inspect(d,name),directory/"dist",digest,image_id,True,dependencies)
    return d,name,receipt


def remove(args):
    dev_host()
    require(HEX.fullmatch(args.sha) and args.confirm == args.sha,"Exact object SHA confirmation required")
    name=deployment_name(args.sha);directory=ROOT/args.sha
    require(directory.is_dir() and not directory.is_symlink(),"Deployment missing")
    receipt=unique_json((directory/"receipt.json").read_bytes())
    require(receipt["objectSha256"]==args.sha and receipt["container"]==name and IMAGE.fullmatch(receipt["image"]),"Deployment receipt mismatch")
    d=docker();info=inspect(d,name)
    if info:
        require(info["Config"].get("Labels",{}).get(LABEL)=="true" and info["Config"]["Labels"].get(LABEL+".object")==args.sha and info["Image"]==receipt["imageId"],"Refusing unrelated container removal")
        command(d+["rm","-f",name])
    cleanup_dist(directory)
    print("PRIVATE_PILOT_REMOVED=PASS; R2_UNCHANGED=YES")


def serve(args):
    return serve_gateway(lambda: load_deployment(args.sha))


def serve_gateway(resolve,allow_unpublished=False):
    # Each request resolves a verified deployment; a stable gateway can switch
    # an atomic activation pointer without restarting or changing the port.
    # A managed gateway must restart even when deliberately unpublished.
    receipt=None if allow_unpublished else resolve()[2]
    slots=threading.BoundedSemaphore(4)
    class Handler(http.server.BaseHTTPRequestHandler):
        protocol_version="HTTP/1.0"
        def setup(self):
            super().setup();self.connection.settimeout(15)
        def log_message(self,*_):pass
        def do_GET(self):self.forward("GET")
        def do_HEAD(self):self.forward("HEAD")
        def forward(self,method):
            if self.headers.get("Host")!=f"127.0.0.1:{PORT}" or not safe_path(self.path):
                self.send_error(400);return
            if not slots.acquire(blocking=False):self.send_error(503);return
            try:
                selected=resolve()
                if selected is None and allow_unpublished:
                    self.send_error(404,"Private site unpublished");return
                d,name,_=selected
                status,mime,location,data=fetch(d,name,self.path,method)
            except Exception:
                self.send_error(502);return
            finally:slots.release()
            self.send_response(status);self.send_header("Content-Type",mime)
            self.send_header("Cache-Control","no-store");self.send_header("X-Content-Type-Options","nosniff")
            self.send_header("Referrer-Policy","no-referrer")
            if location:self.send_header("Location",location)
            self.send_header("Content-Length",str(len(data)));self.end_headers()
            if method=="GET":self.wfile.write(data)
    with http.server.ThreadingHTTPServer(("127.0.0.1",PORT),Handler) as server:
        print(f"PRIVATE_GATEWAY_READY=http://127.0.0.1:{PORT}/; OBJECT_SHA256={receipt['objectSha256'] if receipt else 'managed'}",flush=True)
        server.serve_forever()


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


class Tests(unittest.TestCase):
    def test_bundle(self):
        raw,files=fixture();ref,out=validate_bundle(raw,sha(raw));self.assertEqual(files,out);self.assertEqual(ref["sourceVersion"],1)
    def test_dependency_binding(self):
        raw,_=fixture()
        for field,value in [("treeSha256","bad"),("snapshotSha256","b"*64),("artifactSha256","b"*64),("treeBytes",True),("runtimeImageId","latest"),("path","/host")]:
            candidate=json.loads(raw);candidate["runtimeDependencies"][field]=value;bad=json.dumps(candidate).encode()
            with self.subTest(field=field),self.assertRaises(ValueError):validate_bundle(bad,sha(bad))
        candidate=json.loads(raw);del candidate["runtimeDependencies"];bad=json.dumps(candidate).encode()
        with self.assertRaises(ValueError):validate_bundle(bad,sha(bad))
    def test_legacy_kind_and_metadata(self):
        raw,files=fixture();value=json.loads(raw);value["kind"]="worker-bundle-v1"
        old=json.dumps(value).encode()
        with self.assertRaises(ValueError):validate_bundle(old,sha(old))
        for name in ("server/wrangler.json","server/index.js"):
            bad=encode_fixture({**files,name:b"{}"})
            with self.assertRaises(ValueError):validate_bundle(bad,sha(bad))
    def test_unadmitted_hosting(self):
        with self.assertRaisesRegex(RuntimeError,"BUILD_STANDALONE_HOSTING_NOT_READY"):deploy(None)
        with self.assertRaisesRegex(RuntimeError,"BUILD_STANDALONE_HOSTING_NOT_READY"):load_deployment("a"*64)
    def test_wrong_digest(self):
        raw,_=fixture()
        with self.assertRaises(ValueError):validate_bundle(raw,"f"*64)
    def test_paths(self):
        _,files=fixture()
        for path in ["client/../escape","server/.env","server/.dev.vars.local","client\\x","client/assets/app.css/x","client/ASSETS/APP.CSS","/client/a"]:
            raw=encode_fixture({**files,path:b"x"})
            with self.subTest(path=path),self.assertRaises(ValueError):validate_bundle(raw,sha(raw))
    def test_tampered_artifact(self):
        raw,_=fixture();value=json.loads(raw);value["artifact"]["files"][0]["data"]="YQ==";raw=json.dumps(value).encode()
        with self.assertRaises(ValueError):validate_bundle(raw,sha(raw))
    def test_duplicate_json(self):
        raw=b'{"kind":"x","kind":"y"}'
        with self.assertRaises(ValueError):validate_bundle(raw,sha(raw))
    def test_materialization(self):
        _,files=fixture();root=Path(tempfile.mkdtemp())
        try:
            materialize(root/"dist",files)
            for p,value in files.items():self.assertEqual((root/"dist"/p).read_bytes(),value)
        finally:cleanup_dist(root)
    def test_paths_transport(self):
        self.assertTrue(safe_path("/assets/app.js?v=1"))
        for p in ["//other/","https://other/","/x\r\nX:1","/x\\y","/x#frag"]:self.assertFalse(safe_path(p))
    def test_isolation_args(self):
        args=container_options("test","image",Path("/private/dist"),"a"*64,True)
        for flag in ["--network","none","--read-only","--cap-drop","ALL","--memory-swap","512m","--restart","unless-stopped"]:self.assertIn(flag,args)
        for flag in ["--privileged","-p","--publish","--env-file","--env"]:self.assertNotIn(flag,args)


def main():
    p=argparse.ArgumentParser(description=__doc__);sub=p.add_subparsers(dest="operation",required=True)
    sub.add_parser("self-test")
    s=sub.add_parser("image-smoke");s.add_argument("--image",required=True)
    s=sub.add_parser("deploy");s.add_argument("--bundle",required=True);s.add_argument("--sha",required=True);s.add_argument("--image",required=True);s.add_argument("--revision",required=True)
    for name in ("status","serve"):
        s=sub.add_parser(name);s.add_argument("--sha",required=True)
    s=sub.add_parser("remove");s.add_argument("--sha",required=True);s.add_argument("--confirm",required=True)
    args=p.parse_args()
    if args.operation=="self-test":
        result=unittest.TextTestRunner(verbosity=2).run(unittest.defaultTestLoader.loadTestsFromTestCase(Tests))
        raise SystemExit(0 if result.wasSuccessful() else 1)
    if args.operation=="image-smoke":image_smoke(args.image)
    elif args.operation=="deploy":deploy(args)
    elif args.operation=="serve":serve(args)
    elif args.operation=="remove":remove(args)
    else:
        d,name,receipt=load_deployment(args.sha);status,mime,_,_=fetch(d,name,"/",accept="text/html")
        require(status==200 and mime.startswith("text/html"),"Private deployment health failed")
        print("PRIVATE_DEPLOYMENT=HEALTHY; PUBLIC_ROUTING=NONE\n"+json.dumps(receipt,indent=2))

if __name__=="__main__":
    try:main()
    except (ValueError,RuntimeError,subprocess.TimeoutExpired,OSError) as e:
        raise SystemExit("PILOT_FAILED: "+(str(e) if isinstance(e,(ValueError,RuntimeError)) else type(e).__name__))
