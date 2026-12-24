#!/usr/bin/env python3
"""Canonical publication runtime: verified artifacts and isolated application containers."""
import base64
from collections.abc import Mapping
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import tempfile
import time

from dependency_transfer import receive_tree, verify_tree, identity as file_identity

HEX = re.compile(r"[a-f0-9]{64}\Z")
ID = re.compile(r"[A-Za-z0-9_-]{4,128}\Z")
PART = re.compile(r"[A-Za-z0-9_.@+()\[\] -]{1,255}\Z")
IMAGE = re.compile(r"ghcr\.io/jhector1/zoeskoul-publish-pilot@sha256:[a-f0-9]{64}\Z")
MAX_OBJECT = 96 * 1024 * 1024
MAX_FILE = 67108864
MAX_TOTAL = 64 * 1024 * 1024
MAX_PROBE_BODY = 12 * 1024 * 1024
LABEL = "com.zoeskoul.publish-pilot"
ROOT = None  # Bound only after exact project admission.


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
    return _validate_bundle(unique_json(raw), object_sha)


def check_file_count(a):
    require(isinstance(a["files"],list) and 0 < len(a["files"]) <= 1000, "Artifact file limit")


def _validate_bundle(b, object_sha, staged=None):
    require(isinstance(b, dict) and set(b) == {"kind","buildProjectId","sourceVersion","snapshotSha256","artifact","runtimeDependencies"}, "Bundle shape")
    require(b["kind"] == "node-server-bundle-v1" and isinstance(b["buildProjectId"], str) and ID.fullmatch(b["buildProjectId"]), "Bundle identity")
    require(type(b["sourceVersion"]) is int and 0 < b["sourceVersion"] <= 2**53-1, "Source revision")
    require(isinstance(b["snapshotSha256"], str) and HEX.fullmatch(b["snapshotSha256"]), "Source fingerprint")
    a = b["artifact"]
    require(isinstance(a, dict) and set(a) == {"type","serverOutputPath","assetsOutputPath","entrypoint","sha256","totalBytes","files"}, "Artifact shape")
    require((a["type"],a["serverOutputPath"],a["assetsOutputPath"],a["entrypoint"]) == ("node-server-bundle","dist/server","dist/client","server.js"), "Artifact kind")
    require(isinstance(a["sha256"],str) and HEX.fullmatch(a["sha256"]), "Artifact digest shape")
    require(type(a["totalBytes"]) is int and 0 < a["totalBytes"] <= MAX_TOTAL, "Artifact byte limit")
    check_file_count(a)
    files, seen, total, digest = ({} if staged is None else staged), set(), 0, hashlib.sha256()
    for f in a["files"]:
        require(isinstance(f,dict) and set(f)=={"path","encoding","data"}, "File shape")
        p = f["path"]
        require(isinstance(p,str) and len(p)<=1024, "Path length")
        parts=p.split("/")
        require(len(parts)>=2 and parts[0] in ("server","client") and all(PART.fullmatch(x) and x not in (".","..") and not re.match(r"^\.(env|dev\.vars)(\.|$)",x,re.I) for x in parts), "Unsafe artifact path")
        require(p.casefold() not in seen, "Duplicate artifact path")
        seen.add(p.casefold())
        data=f["data"]
        require(f["encoding"]=="base64", "File encoding limit")
        if staged is None:
            require(isinstance(data,str) and len(data)<=4*((MAX_FILE+2)//3), "File encoding limit")
            value=base64.b64decode(data,validate=True)
            require(base64.b64encode(value).decode()==data and len(value)<=MAX_FILE, "Noncanonical file bytes")
            files[p]=value
        else:
            staged.entries[p]=data
        total+=file_size(files,p)
        require(total<=MAX_TOTAL, "Artifact total limit")
        digest.update(p.encode()); digest.update(b"\0")
        for block in file_chunks(files,p):digest.update(block)
        digest.update(b"\0")
    # Detect path/file prefix conflicts case-insensitively before materializing anything.
    for p in seen:
        parts=p.split("/")
        require(not any("/".join(parts[:i]) in seen for i in range(1,len(parts))), "Artifact file/directory collision")
    require(total==a["totalBytes"] and digest.hexdigest()==a["sha256"], "Artifact integrity mismatch")
    require("server/server.js" in files and file_size(files,"server/server.js") and any(p.startswith("client/") and file_size(files,p) for p in files), "Missing server or client artifact")
    require(not any(p in files for p in ("server/wrangler.json", "server/index.js")), "Legacy Worker artifact denied")
    deps=b["runtimeDependencies"]
    require(isinstance(deps,dict) and set(deps)=={"format","layerKey","runtimeImageId","packageSha256","lockSha256","snapshotSha256","artifactSha256","treeSha256","treeBytes","treeEntries"}, "Runtime dependency receipt shape")
    require(deps["format"]=="zoebuild-dependency-tree-v1" and deps["snapshotSha256"]==b["snapshotSha256"] and deps["artifactSha256"]==a["sha256"], "Runtime dependency receipt binding")
    require(all(isinstance(deps[k],str) and HEX.fullmatch(deps[k]) for k in ("layerKey","packageSha256","lockSha256","treeSha256")), "Runtime dependency digest shape")
    require(isinstance(deps["runtimeImageId"],str) and re.fullmatch(r"sha256:[a-f0-9]{64}",deps["runtimeImageId"]), "Runtime dependency image identity")
    require(all(type(deps[k]) is int and 0<deps[k]<=2**53-1 for k in ("treeBytes","treeEntries")), "Runtime dependency size identity")
    return {"projectId":b["buildProjectId"],"sourceVersion":b["sourceVersion"],"snapshotSha256":b["snapshotSha256"],"artifactSha256":a["sha256"],"objectSha256":object_sha,"runtimeDependencies":deps}, files


# The production reader accepts the existing V1 JSON framing. Only bounded
# scalar metadata and one block of encoded/decoded bytes are held at a time.
# The private, unnamed spool has no artifact path controlled by the caller.
BUNDLE_BLOCK = 64 * 1024


class StagedFiles(Mapping):
    def __init__(self, spool):
        self.spool=spool
        self.entries={}
    def __iter__(self):return iter(self.entries)
    def __len__(self):return len(self.entries)
    def __contains__(self,path):return path in self.entries
    def __getitem__(self,path):return b"".join(self.chunks(path))
    def size(self,path):return self.entries[path][1]
    def chunks(self,path):
        offset,left=self.entries[path]
        self.spool.seek(offset)
        while left:
            block=self.spool.read(min(left,BUNDLE_BLOCK))
            require(bool(block),"Staged artifact truncated")
            left-=len(block)
            yield block


def file_size(files,path):
    return files.size(path) if isinstance(files,StagedFiles) else len(files[path])


def file_chunks(files,path):
    if isinstance(files,StagedFiles):yield from files.chunks(path)
    else:
        data=files[path]
        for i in range(0,len(data),BUNDLE_BLOCK):yield data[i:i+BUNDLE_BLOCK]


def file_matches(files,path,stream):
    for block in file_chunks(files,path):
        if stream.read(len(block))!=block:return False
    return not stream.read(1)


class BundleReader:
    """Specialized, schema-bounded JSON reader, not a general JSON parser."""
    SPECIAL=re.compile(rb'["\\\x00-\x1f]')
    NONSPACE=re.compile(rb'[^ \t\r\n]')
    DELIMITER=re.compile(rb'[ \t\r\n,}\]]')
    ROOT_KEYS={"kind","buildProjectId","sourceVersion","snapshotSha256","artifact","runtimeDependencies"}
    ARTIFACT_KEYS={"type","serverOutputPath","assetsOutputPath","entrypoint","sha256","totalBytes","files"}
    DEP_KEYS={"format","layerKey","runtimeImageId","packageSha256","lockSha256","snapshotSha256","artifactSha256","treeSha256","treeBytes","treeEntries"}
    FILE_KEYS={"path","encoding","data"}
    def __init__(self,stream,length,spool):
        require(length is None or type(length) is int and 0<length<=MAX_OBJECT,"Bundle byte limit")
        self.stream=stream;self.length=length;self.spool=spool
        self.buffer=b"";self.pos=0;self.received=0;self.eof=False
        self.digest=hashlib.sha256();self.total=0
    def fill(self):
        if self.pos<len(self.buffer):return True
        if self.eof:return False
        n=min(BUNDLE_BLOCK,MAX_OBJECT+1-self.received)
        if self.length is not None:n=min(n,self.length-self.received)
        if n==0:self.eof=True;return False
        block=self.stream.read(n)
        require(isinstance(block,bytes) and len(block)<=n,"Invalid bundle stream")
        if not block:
            require(self.length is None or self.received==self.length,"Truncated bundle stream")
            self.eof=True;return False
        self.received+=len(block);require(self.received<=MAX_OBJECT,"Bundle byte limit")
        self.digest.update(block);self.buffer=block;self.pos=0
        return True
    def peek(self):
        return self.buffer[self.pos:self.pos+1] if self.fill() else b""
    def take(self,n):
        out=bytearray()
        while len(out)<n:
            require(self.fill(),"Truncated bundle JSON")
            k=min(n-len(out),len(self.buffer)-self.pos)
            out.extend(self.buffer[self.pos:self.pos+k]);self.pos+=k
        return bytes(out)
    def space(self):
        while self.fill():
            match=self.NONSPACE.search(self.buffer,self.pos)
            if match:self.pos=match.start();return
            self.pos=len(self.buffer)
    def expect(self,token):
        self.space();require(self.take(1)==token,"Invalid bundle JSON")
    def string_parts(self):
        self.expect(b'"')
        while self.fill():
            match=self.SPECIAL.search(self.buffer,self.pos)
            end=match.start() if match else len(self.buffer)
            if end>self.pos:
                part=self.buffer[self.pos:end];self.pos=end;yield part
            if not match:continue
            token=self.take(1)
            if token==b'"':return
            require(token==b'\\',"Invalid bundle string")
            escape=self.take(1)
            if escape==b'u':escape+=self.take(4)
            # All admitted metadata and base64 are ASCII. The original
            # validator likewise rejects non-ASCII paths and identifiers.
            yield json.loads(b'"\\'+escape+b'"').encode('utf-8')
        raise ValueError("Truncated bundle string")
    def scalar(self):
        self.space();token=self.peek();raw=bytearray()
        if token==b'"':
            for part in self.string_parts():
                raw.extend(part);require(len(raw)<=4096,"Bundle metadata limit")
            return raw.decode('utf-8')
        while self.fill():
            match=self.DELIMITER.search(self.buffer,self.pos)
            end=match.start() if match else len(self.buffer)
            require(len(raw)+end-self.pos<=64,"Bundle metadata limit")
            raw.extend(self.buffer[self.pos:end]);self.pos=end
            if match:break
        # Numeric/boolean/null scalars only; structures are schema-directed.
        require(bool(raw) and raw[:1] not in (b'{',b'['),"Invalid bundle scalar")
        return json.loads(raw)
    def object(self,keys,readers=None):
        readers=readers or {};self.expect(b'{');result={};self.space()
        if self.peek()==b'}':self.take(1);return result
        while True:
            self.space();require(self.peek()==b'"',"Invalid bundle key")
            key=self.scalar();require(key in keys and key not in result,"Unknown or duplicate bundle field")
            self.expect(b':');result[key]=readers.get(key,self.scalar)()
            self.space();token=self.take(1)
            if token==b'}':return result
            require(token==b',',"Invalid bundle JSON")
    def data(self):
        offset=self.spool.tell();size=0;carry=b''
        def write(encoded,final=False):
            nonlocal size
            if not encoded:return
            require(final or b'=' not in encoded,"Noncanonical file bytes")
            value=base64.b64decode(encoded,validate=True)
            require(base64.b64encode(value)==encoded,"Noncanonical file bytes")
            size+=len(value);self.total+=len(value)
            require(size<=MAX_FILE and self.total<=MAX_TOTAL,"Artifact byte limit")
            require(self.spool.write(value)==len(value),"Staged artifact short write")
        for part in self.string_parts():
            data=carry+part
            # Retain at most the last quartet until the closing quote.
            end=max(0,((len(data)-1)//4)*4)
            write(data[:end]);carry=data[end:]
        write(carry,final=True)
        return offset,size
    def files(self):
        self.expect(b'[');items=[];self.space()
        if self.peek()==b']':self.take(1);return items
        while True:
            items.append(self.object(self.FILE_KEYS,{'data':self.data}))
            check_file_count({'files':items})
            self.space();token=self.take(1)
            if token==b']':return items
            require(token==b',',"Invalid bundle JSON")
    def read(self):
        bundle=self.object(self.ROOT_KEYS,{
            'artifact':lambda:self.object(self.ARTIFACT_KEYS,{'files':self.files}),
            'runtimeDependencies':lambda:self.object(self.DEP_KEYS)})
        self.space();require(not self.peek(),"Trailing bundle bytes")
        return bundle


@contextmanager
def staged_bundle(root,stream,object_sha,length=None):
    require(isinstance(object_sha,str) and HEX.fullmatch(object_sha),"Object SHA256 shape")
    with tempfile.TemporaryFile(mode='w+b',dir=root) as spool:
        reader=BundleReader(stream,length,spool)
        bundle=reader.read()
        require(reader.digest.hexdigest()==object_sha,"Object SHA256 mismatch")
        spool.flush()
        yield _validate_bundle(bundle,object_sha,StagedFiles(spool))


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
HTTP_PROGRAM=r'''const http=require('node:http'),crypto=require('node:crypto');
const [method,path,accept,origin,mode,limit]=process.argv.slice(1);
const bufferedMax=12*1024*1024;
const digestOnly=mode==='digest';
const max=digestOnly?Number(limit):bufferedMax;
if(!Number.isSafeInteger(max)||max<0||(mode!==undefined&&!digestOnly))process.exit(2);
const fail=()=>process.exit(2);
const req=http.request({hostname:'127.0.0.1',port:5173,method,path,headers:{accept,'accept-encoding':'identity',...(origin?{'x-zoebuild-application-origin':origin}:{})}},res=>{
  let size=0;const chunks=[],hash=crypto.createHash('sha256');
  res.on('data',c=>{size+=c.length;if(size>max){res.destroy();fail();}if(digestOnly)hash.update(c);else chunks.push(c);});
  res.on('aborted',fail);res.on('error',fail);
  res.on('end',()=>{const meta={status:res.statusCode,contentType:res.headers['content-type']||'application/octet-stream',location:res.headers.location||''};
    if(digestOnly){if(size!==max)fail();process.stdout.write(JSON.stringify({...meta,byteLength:size,sha256:hash.digest('hex')}));}
    else process.stdout.write(JSON.stringify({...meta,body:Buffer.concat(chunks).toString('base64')}));});
});req.setTimeout(10000,()=>req.destroy());req.on('error',fail);req.end();'''


def safe_path(p):
    return isinstance(p,str) and 0<len(p)<=2048 and p.startswith("/") and not p.startswith("//") and not re.search(r"[\\#\x00-\x20\x7f-\uffff]",p)


def _probe(d,name,path,method,accept,hosted_origin,extra=()):
    require(method in ("GET","HEAD") and safe_path(path), "Invalid request")
    args=[hosted_origin or "",*extra] if extra else ([hosted_origin] if hosted_origin is not None else [])
    r=unique_json(command(d+["exec",name,"node","-e",HTTP_PROGRAM,method,path,accept]+args,timeout=15).stdout)
    require(type(r["status"]) is int and 200<=r["status"]<=599, "Response status invalid")
    require(isinstance(r["contentType"],str) and len(r["contentType"])<=200 and not re.search(r"[^\x20-\x7e]",r["contentType"]), "Response content type invalid")
    require(isinstance(r["location"],str) and (not r["location"] or safe_path(r["location"])), "External redirect unsupported in private pilot")
    return r


def fetch(d,name,path,method="GET",accept="*/*",hosted_origin=None):
    r=_probe(d,name,path,method,accept,hosted_origin)
    require(set(r)=={"status","contentType","location","body"},"Buffered response shape")
    data=base64.b64decode(r["body"],validate=True)
    require(len(data)<=MAX_PROBE_BODY, "Response limit")
    return r["status"],r["contentType"],r["location"],data


def probe_asset(d,name,files,p,hosted_origin=None):
    """Hash the actual HTTP body in the admitted runtime, not another large
    base64 response in the controller. Compare with the exact staged file."""
    size=file_size(files,p)
    require(0<=size<=MAX_FILE,"Artifact file limit")
    digest=hashlib.sha256()
    for block in file_chunks(files,p):digest.update(block)
    r=_probe(d,name,"/"+p[7:],"GET","*/*",hosted_origin,("digest",str(size)))
    require(set(r)=={"status","contentType","location","byteLength","sha256"},"Asset receipt shape")
    require(r["status"]==200 and not r["location"] and type(r["byteLength"]) is int and r["byteLength"]==size and r["sha256"]==digest.hexdigest(),"Client asset integrity mismatch")
    return r["contentType"]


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
        mime=probe_asset(d,name,files,p,hosted_origin=hosted_origin)
        require((suffix==".css" and mime.lower().startswith("text/css")) or (suffix==".js" and re.match(r"^(text|application)/(javascript|ecmascript)(;|$)",mime,re.I)),"Client asset MIME mismatch")
        checked.append(p)
    # Validate a directly referenced image if the site has one. No requirement that
    # unused source assets survive tree shaking.
    images=[p for p in files if p.startswith("client/") and re.search(r"\.(png|jpe?g|webp|gif|svg|avif)$",p,re.I) and (b'"/'+p[7:].encode()+b'"' in home or b"'/"+p[7:].encode()+b"'" in home)]
    if images:
        p=images[0];mime=probe_asset(d,name,files,p,hosted_origin=hosted_origin)
        require(mime.startswith("image/"),"Published image MIME mismatch")
    print("SSR_HTTP=200; CLIENT_JS_CSS=VERIFIED; REFERENCED_IMAGE="+("VERIFIED" if images else "NOT_PRESENT"),flush=True)


def materialize(dist, files):
    dist.mkdir(mode=0o755)
    for p in files:
        target=dist/p
        target.parent.mkdir(parents=True,exist_ok=True,mode=0o755)
        with target.open("xb") as out:
            for block in file_chunks(files,p):out.write(block)
            out.flush();os.fchmod(out.fileno(),0o444);os.fsync(out.fileno())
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
            require(rel in files and stat.S_ISREG(s.st_mode) and s.st_uid==os.getuid() and stat.S_IMODE(s.st_mode)==0o444 and s.st_nlink==1 and s.st_size==file_size(files,rel),"RETAINED_ARTIFACT_FILE_INVALID")
            fd=os.open(p,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
            with os.fdopen(fd,"rb") as f:
                require(file_identity(os.fstat(f.fileno()))==file_identity(s) and file_matches(files,rel,f) and file_identity(os.fstat(f.fileno()))==file_identity(s),"RETAINED_ARTIFACT_BYTES_INVALID")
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
