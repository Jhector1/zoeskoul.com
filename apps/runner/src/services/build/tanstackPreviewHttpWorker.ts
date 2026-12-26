/**
 * Dedicated loopback-only HTTP transport for future TanStack Start previews.
 * This Python worker is run with trusted argv inside an isolated executor
 * container via docker exec (never on the ZoeBuild host). It intentionally
 * does not follow redirects, accept browser cookies, or contact arbitrary
 * destinations. Not connected to any route in Phase 3B1.
 */
import { ZOEBUILD_PREVIEW_TRANSPORT_LIMITS, ZOEBUILD_RENDERER_LIMITS, ZOEBUILD_TIMING, ZOEBUILD_PREVIEW_CAPACITY } from "@zoeskoul/build-executor-contracts";
import {DATABASE_PROBE_WORKER_MS,PUBLICATION_DATABASE_PROBE_WORKER_MS} from "./publicationRuntimeAuthorityBudget.js";
import {STANDALONE_DATABASE_PROBE} from "./standaloneDatabaseRuntimeProbe.js";

export const TANSTACK_PREVIEW_HTTP_WORKER = String.raw`
import base64, binascii, concurrent.futures, hashlib, http.client, http.cookiejar, json, os, re, socket, subprocess, sys, threading, time, urllib.request

MAX_REQUEST = ${ZOEBUILD_PREVIEW_TRANSPORT_LIMITS.requestBytes}
MAX_RESPONSE = ${ZOEBUILD_PREVIEW_TRANSPORT_LIMITS.responseBytes}
MAX_LINE = ${ZOEBUILD_PREVIEW_TRANSPORT_LIMITS.requestFrameBytes}
MAX_STATEFUL_BODY = ${ZOEBUILD_RENDERER_LIMITS.statefulRequestBodyBytes}
MAX_COMPILED_ASSET = ${ZOEBUILD_RENDERER_LIMITS.compiledAssetBytes}
COMPILED_ASSET_CHUNK = ${ZOEBUILD_RENDERER_LIMITS.compiledAssetChunkBytes}
LOCK = threading.Lock()
POOL = concurrent.futures.ThreadPoolExecutor(max_workers=${ZOEBUILD_PREVIEW_CAPACITY.httpWorkerActive})
# Bound the executor's own queue even if its trusted upstream violates the
# multiplexing window. Blocking the stdin reader propagates pipe backpressure.
POOL_ADMISSION = threading.BoundedSemaphore(${ZOEBUILD_PREVIEW_CAPACITY.httpWorkerActive + ZOEBUILD_PREVIEW_CAPACITY.httpWorkerQueued})
def release_pool_admission(_):
    POOL_ADMISSION.release()

class WorkerFailure(Exception):
    def __init__(self, code):
        self.code = code

# Internal-only synthetic API verification. No destination, arbitrary headers,
# control-plane cookies, redirects, or response bodies cross the worker boundary.
# A and B are isolated, ephemeral cookie jars; anonymous never retains cookies.
class CookieResponse:
    def __init__(self, headers):
        self.headers = headers
    def info(self):
        return self.headers

# Native preview RPC only. One worker per executor container; each authorized
# durable grant receives a separate in-memory jar. No cookie reaches the host,
# public resource reads, other grants, or the editor. Reuse the standard-library
# cookie policy already used by the private verification transport.
RPC_SESSION_LOCK = threading.Lock()
RPC_SESSIONS = {}
RPC_SESSION_LIMIT = ${ZOEBUILD_PREVIEW_CAPACITY.httpWorkerRpcSessions}
RPC_SESSION_LIFETIME = ${ZOEBUILD_TIMING.httpWorker.rpcSessionLifetimeMs / 1000}

def rpc_remaining(deadline):
    remaining = (deadline - time.time_ns() // 1000000) / 1000
    if remaining <= 0:
        raise WorkerFailure("deadline")
    return remaining

def acquire_rpc_session(scope, deadline):
    now = time.monotonic()
    with RPC_SESSION_LOCK:
        for key, entry in list(RPC_SESSIONS.items()):
            if entry[2] <= now and entry[3] == 0:
                del RPC_SESSIONS[key]
        entry = RPC_SESSIONS.get(scope)
        if entry is None:
            if len(RPC_SESSIONS) >= RPC_SESSION_LIMIT:
                raise WorkerFailure("worker_protocol")
            entry = [http.cookiejar.CookieJar(policy=http.cookiejar.DefaultCookiePolicy(
                strict_ns_domain=http.cookiejar.DefaultCookiePolicy.DomainStrict)), threading.Lock(), now + RPC_SESSION_LIFETIME, 0]
            RPC_SESSIONS[scope] = entry
        if entry[2] <= now:
            raise WorkerFailure("deadline")
        entry[3] += 1
    try:
        if not entry[1].acquire(timeout=rpc_remaining(deadline)):
            raise WorkerFailure("deadline")
    except BaseException:
        with RPC_SESSION_LOCK:
            entry[3] -= 1
        raise
    return entry

def release_rpc_session(entry):
    entry[1].release()
    with RPC_SESSION_LOCK:
        entry[3] -= 1

def validate_private_api_checks(checks):
    if not isinstance(checks, list) or not 1 <= len(checks) <= 8 or len(json.dumps(checks, ensure_ascii=False, separators=(",", ":")).encode()) > 32768:
        raise ValueError("checks")
    for step in checks:
        if not isinstance(step, dict) or not {"method", "path", "session", "status"} <= set(step) or not set(step) <= {"method", "path", "session", "status", "bodyJson", "expectJson"}:
            raise ValueError("check")
        if step["method"] not in ("GET", "POST", "PUT", "PATCH", "DELETE") or step["session"] not in ("a", "b", "anonymous"):
            raise ValueError("check")
        path = step["path"]
        if not isinstance(path, str) or len(path) > 240 or not re.fullmatch(r"/api/[A-Za-z0-9_-]+(?:/[A-Za-z0-9_-]+)*", path):
            raise ValueError("path")
        status = step["status"]
        if type(status) is not int or not 200 <= status <= 499:
            raise ValueError("status")
        if "bodyJson" in step:
            raw = step["bodyJson"]
            if step["method"] == "GET" or not isinstance(raw, str) or len(raw.encode()) > 4096 or not isinstance(json.loads(raw), dict):
                raise ValueError("body")
        if "expectJson" in step:
            assertion = step["expectJson"]
            if not isinstance(assertion, dict) or set(assertion) != {"keys", "value"}:
                raise ValueError("assertion")
            keys, value = assertion["keys"], assertion["value"]
            if not isinstance(keys, list) or not 1 <= len(keys) <= 8 or any(not isinstance(k, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", k) or k in ("__proto__", "constructor", "prototype") for k in keys):
                raise ValueError("keys")
            if not (value is None or type(value) is bool or type(value) is int and abs(value) <= 9007199254740991 or isinstance(value, str) and len(value.encode()) <= 512):
                raise ValueError("value")
    if not any(s["method"] != "GET" for s in checks) or not any("expectJson" in s for s in checks):
        raise ValueError("checks")
    return checks

def verify_private_api(item):
    if set(item) != {"id", "operation", "checks", "deadlineMs"}:
        raise ValueError("operation")
    checks = validate_private_api_checks(item["checks"])
    deadline = item["deadlineMs"]
    now = time.time_ns() // 1000000
    if type(deadline) is not int or not now < deadline <= now + ${ZOEBUILD_TIMING.privateVerification.privateApiWorkerMaxMs}:
        raise WorkerFailure("deadline")
    jars = {name: http.cookiejar.CookieJar(policy=http.cookiejar.DefaultCookiePolicy(strict_ns_domain=http.cookiejar.DefaultCookiePolicy.DomainStrict)) for name in ("a", "b")}
    for index, step in enumerate(checks):
        remaining = (deadline - time.time_ns() // 1000000) / 1000
        if remaining <= 0:
            raise WorkerFailure("deadline")
        connection = http.client.HTTPConnection("127.0.0.1", 5173, timeout=min(2.0, remaining))
        try:
            request = urllib.request.Request("http://127.0.0.1:5173" + step["path"], method=step["method"])
            jar = jars.get(step["session"])
            if jar is not None:
                jar.add_cookie_header(request)
            headers = {"Accept": "application/json", "Accept-Encoding": "identity", "Origin": "http://127.0.0.1:5173"}
            cookie = request.get_header("Cookie")
            if cookie:
                if len(cookie) > 4096 or any(ord(c) < 32 or ord(c) > 126 for c in cookie):
                    raise ValueError("cookie")
                headers["Cookie"] = cookie
            body = step.get("bodyJson")
            if body is not None:
                headers["Content-Type"] = "application/json"
                body = body.encode()
            connection.request(step["method"], step["path"], body=body, headers=headers)
            reply = connection.getresponse()
            data = reply.read(65537)
            if len(data) > 65536 or reply.status != step["status"]:
                return {"id": item["id"], "failedStep": index}
            if jar is not None:
                cookies = reply.headers.get_all("Set-Cookie", [])
                if len(cookies) > 8 or any(len(c) > 4096 for c in cookies):
                    return {"id": item["id"], "failedStep": index}
                jar.extract_cookies(CookieResponse(reply.headers), request)
                if len(jar) > 16:
                    return {"id": item["id"], "failedStep": index}
            if "expectJson" in step:
                if reply.getheader("Content-Type", "").split(";", 1)[0].strip().lower() != "application/json":
                    return {"id": item["id"], "failedStep": index}
                assertion = step["expectJson"]
                value = json.loads(data.decode("utf-8", errors="strict"))
                for key in assertion["keys"]:
                    if not isinstance(value, dict) or key not in value:
                        return {"id": item["id"], "failedStep": index}
                    value = value[key]
                expected = assertion["value"]
                if type(value) is not type(expected) or value != expected:
                    return {"id": item["id"], "failedStep": index}
        except (OSError, http.client.HTTPException, ValueError, UnicodeError):
            return {"id": item["id"], "failedStep": index}
        finally:
            connection.close()
        if time.time_ns() // 1000000 >= deadline:
            raise WorkerFailure("deadline")
    return {"id": item["id"], "stepsPassed": len(checks)}


# Separate, ephemeral browser lane. The caller has already fenced the exact
# database runtime. Never accepts a host, port, arbitrary headers or redirects.
def verify_browser_request(item):
    if set(item) != {"id", "operation", "request", "deadlineMs"}:
        raise ValueError("browser operation")
    r = item["request"]
    if not isinstance(r, dict) or set(r) != {"kind", "path", "method", "accept", "contentType", "cookie", "bodyBase64"} or r["kind"] != "browser-request":
        raise ValueError("browser request")
    def printable(value, limit):
        return isinstance(value, str) and len(value) <= limit and all(32 <= ord(c) <= 126 for c in value)
    path, method = r["path"], r["method"]
    if not printable(path, 4096) or not printable(r["accept"], 256) or not printable(r["contentType"], 180) or not printable(r["cookie"], 4096):
        raise ValueError("browser headers")
    rpc = re.fullmatch(r"_serverFn/[a-f0-9]{64}(?:\?payload=[^&#]*)?", path) is not None
    if not rpc and (not re.fullmatch(r"(?:[A-Za-z0-9_-]+(?:/[A-Za-z0-9_-]+)*/?)?", path) or re.match(r"(?:api|_serverfn|__zoe_verification_host__)(?:/|$)", path, re.I)):
        raise ValueError("browser path")
    raw = r["bodyBase64"]
    if not isinstance(raw, str) or len(raw) > 4*((MAX_STATEFUL_BODY+2)//3):
        raise ValueError("browser body")
    body = base64.b64decode(raw, validate=True)
    if base64.b64encode(body).decode("ascii") != raw:
        raise ValueError("browser body")
    if method == "POST":
        if not rpc or "?" in path or not re.fullmatch(r"application/json(?:;\s*charset=utf-8)?", r["contentType"], re.I) or not 0 < len(body) <= MAX_STATEFUL_BODY or not isinstance(json.loads(body.decode("utf-8")), dict):
            raise ValueError("browser mutation")
    elif method != "GET" or body or (r["contentType"] and (not rpc or not re.fullmatch(r"application/json(?:;\s*charset=utf-8)?", r["contentType"], re.I))):
        raise ValueError("browser method")
    deadline = item["deadlineMs"]
    remaining = (deadline - time.time_ns() // 1000000) / 1000 if type(deadline) is int else -1
    if not 0 < remaining <= ${ZOEBUILD_TIMING.privateVerification.browserWorkerMaxMs / 1000}:
        raise WorkerFailure("deadline")
    headers = {"Accept": r["accept"] or "*/*", "Accept-Encoding": "identity"}
    if rpc:
        headers.update({"X-TSR-ServerFn": "true", "Origin": "http://127.0.0.1:5173"})
    if r["cookie"]:
        headers["Cookie"] = r["cookie"]
    if r["contentType"]:
        headers["Content-Type"] = r["contentType"]
    connection = http.client.HTTPConnection("127.0.0.1", 5173, timeout=min(remaining, 10))
    try:
        connection.request(method, "/" + path, body=body if method == "POST" else None, headers=headers)
        reply = connection.getresponse()
        data = reply.read(MAX_RESPONSE + 1)
        cookies = reply.headers.get_all("Set-Cookie", [])
        content_type = reply.headers.get_all("Content-Type", [])
        if len(data) > MAX_RESPONSE or not 200 <= reply.status <= 599 or 300 <= reply.status < 400 or len(cookies) > 8 or any(not printable(c, 4096) or not c for c in cookies) or len(content_type) != 1 or not printable(content_type[0], 180) or not content_type[0]:
            raise WorkerFailure("vite_response")
        safe = {"content-type": content_type[0]}
        for key in ("x-tss-serialized", "x-tss-raw"):
            values = reply.headers.get_all(key, [])
            if values:
                if len(values) != 1 or not printable(values[0], 180):
                    raise WorkerFailure("vite_response")
                safe[key] = values[0]
        if time.time_ns() // 1000000 >= deadline:
            raise WorkerFailure("deadline")
        return {"id": item["id"], "status": reply.status, "headers": safe, "bodyBase64": base64.b64encode(data).decode("ascii"), "setCookies": cookies}
    finally:
        connection.close()


# Canonical native application-origin lane. Authorization and project/lease
# fencing occur in TypeScript before this worker is reached. The worker still
# accepts no destination or arbitrary headers and never follows redirects.
def native_application_http(item):
    expected={"id","operation","path","method","accept","contentType","cookie","range","host","origin","serverFn","bodyBase64","deadlineMs"}
    if set(item)-{"fetchSite"}!=expected or item.get("operation")!="native-application-http":
        raise ValueError("native request")
    def printable(value,limit):
        return isinstance(value,str) and len(value)<=limit and all(32<=ord(c)<=126 for c in value)
    path,method=item["path"],item["method"]
    if method not in ("GET","HEAD","POST","PUT","PATCH","DELETE","OPTIONS") or not printable(path,4096) or not path.startswith("/") or path.startswith("//") or "\\" in path or "#" in path:
        raise ValueError("native request")
    for key,limit in (("accept",256),("contentType",180),("cookie",8192),("range",180),("host",253),("origin",300)):
        if not printable(item[key],limit): raise ValueError("native headers")
    raw=item["bodyBase64"]
    if not isinstance(raw,str) or len(raw)>((MAX_REQUEST+2)//3)*4: raise ValueError("native body")
    body=base64.b64decode(raw,validate=True)
    if len(body)>MAX_REQUEST or method in ("GET","HEAD","OPTIONS") and body: raise ValueError("native body")
    deadline=item["deadlineMs"]
    remaining=(deadline-time.time_ns()//1000000)/1000 if type(deadline) is int else -1
    if not 0<remaining<=${ZOEBUILD_TIMING.nativeHttp.executionMs / 1000}: raise WorkerFailure("deadline")
    headers={"Accept":item["accept"] or "*/*","Accept-Encoding":"identity","Host":item["host"],"Origin":item["origin"],"X-Forwarded-Host":item["host"],"X-Forwarded-Proto":"https"}
    if "fetchSite" in item:
        fetch_site=item["fetchSite"]
        if fetch_site not in ("same-origin","same-site","cross-site","none"):
            raise ValueError("native fetch metadata")
        headers["Sec-Fetch-Site"]=fetch_site
    if type(item["serverFn"]) is not bool: raise ValueError("native server function header")
    if item["serverFn"]: headers["X-TSR-ServerFn"]="true"
    if item["contentType"]: headers["Content-Type"]=item["contentType"]
    if item["cookie"]: headers["Cookie"]=item["cookie"]
    if item["range"]: headers["Range"]=item["range"]
    connection=http.client.HTTPConnection("127.0.0.1",5173,timeout=min(remaining,${ZOEBUILD_TIMING.nativeHttp.socketIdleMs / 1000}))
    try:
        try:
            connection.connect()
        except (socket.timeout, TimeoutError, OSError):
            raise WorkerFailure("loopback_connection")
        try:
            connection.request(method,path,body=body if method in ("POST","PUT","PATCH","DELETE") else None,headers=headers)
            reply=connection.getresponse()
            data=reply.read(MAX_RESPONSE+1)
        except (socket.timeout, TimeoutError, http.client.HTTPException, OSError):
            raise WorkerFailure("vite_request")
        if len(data)>MAX_RESPONSE or not 200<=reply.status<=599: raise WorkerFailure("vite_response")
        cookies=reply.headers.get_all("Set-Cookie",[])
        if len(cookies)>16 or any(not printable(c,4096) or not c for c in cookies): raise WorkerFailure("vite_response")
        safe={}
        for source,target in (("Content-Type","content-type"),("Location","location"),("Content-Range","content-range"),("Accept-Ranges","accept-ranges"),("ETag","etag"),("Last-Modified","last-modified"),("Content-Disposition","content-disposition"),("X-TSS-Serialized","x-tss-serialized"),("X-TSS-Raw","x-tss-raw")):
            values=reply.headers.get_all(source,[])
            if values:
                if len(values)!=1 or not printable(values[0],4096): raise WorkerFailure("vite_response")
                safe[target]=values[0]
        # HEAD must retain the representation length even though it has no
        # body. Restrict this to native AV; HTML is transformed at the gateway.
        if method in ("GET","HEAD") and reply.status in (200,206) and re.match(r"^(audio|video)/",safe.get("content-type", ""),re.I):
            values=reply.headers.get_all("Content-Length",[])
            if values:
                if len(values)!=1 or not re.fullmatch(r"[0-9]{1,16}",values[0]): raise WorkerFailure("vite_response")
                safe["content-length"]=values[0]
        if 300<=reply.status<400 and reply.status!=304 and "location" not in safe: raise WorkerFailure("vite_response")
        if time.time_ns()//1000000>=deadline: raise WorkerFailure("deadline")
        return {"id":item["id"],"status":reply.status,"headers":safe,"bodyBase64":base64.b64encode(data).decode("ascii"),"setCookies":cookies}
    finally:
        connection.close()


def canonical_media_path(path):
    from urllib.parse import unquote, quote
    if not path.startswith("/media/"):
        return False
    for part in path[1:].split("/"):
        decoded = unquote(part, errors="strict")
        if (not decoded or decoded.startswith(".") or quote(decoded, safe="-_.!~*'()") != part
                or any(c in "/\\%?#:" or ord(c) < 32 or ord(c) == 127 for c in decoded)):
            return False
    return True


def verify_compiled_asset(item):
    # Trusted, internal-only GET of an already admitted immutable client asset.
    # Return identity evidence, never the large body or upstream error content.
    if set(item) != {"id", "operation", "path", "accept", "byteLength", "sha256", "deadlineMs"}:
        raise ValueError("compiled asset request")
    path, accept, size, expected, deadline = (item[k] for k in ("path", "accept", "byteLength", "sha256", "deadlineMs"))
    if (not isinstance(path, str) or len(path) > 4096 or not (re.fullmatch(r"/(?:[A-Za-z0-9_.-]+/)*[A-Za-z0-9_.-]+", path) or canonical_media_path(path))
        or any(part in (".", "..") for part in path.split("/"))
        or path.split("/")[1].lower() in ("api", "_serverfn", ".well-known")
        or accept not in ("*/*", "text/css") or type(size) is not int or not MAX_RESPONSE < size <= MAX_COMPILED_ASSET
        or not isinstance(expected, str) or not re.fullmatch(r"[a-f0-9]{64}", expected) or type(deadline) is not int):
        raise ValueError("compiled asset request")
    def remaining():
        seconds = (deadline - time.time_ns() // 1000000) / 1000
        if not 0 < seconds <= ${ZOEBUILD_TIMING.privateVerification.compiledAssetMs / 1000}:
            raise WorkerFailure("deadline")
        return seconds
    connection = http.client.HTTPConnection("127.0.0.1", 5173, timeout=remaining())
    try:
        try:
            connection.connect()
        except OSError:
            raise WorkerFailure("loopback_connection")
        try:
            connection.request("GET", path, headers={"Accept": accept, "Accept-Encoding": "identity"})
            reply = connection.getresponse()
            mime = reply.headers.get_all("Content-Type", [])
            if (reply.status != 200 or len(mime) != 1 or not 0 < len(mime[0]) <= 180
                or any(ord(ch) < 32 or ord(ch) > 126 for ch in mime[0])):
                raise WorkerFailure("vite_response")
            digest, count = hashlib.sha256(), 0
            while True:
                remaining()
                chunk = reply.read1(min(COMPILED_ASSET_CHUNK, size - count + 1))
                if not chunk:
                    break
                count += len(chunk)
                if count > size:
                    raise WorkerFailure("vite_response")
                digest.update(chunk)
            remaining()
            if count != size or digest.hexdigest() != expected:
                raise WorkerFailure("vite_response")
            return {"id": item["id"], "status": 200, "contentType": mime[0], "byteLength": count, "sha256": digest.hexdigest()}
        except (OSError, http.client.HTTPException):
            raise WorkerFailure("vite_request")
    finally:
        connection.close()


def perform(item):
    ident = item.get("id")
    connection = None
    rpc_session = None
    try:
        method, path = item.get("method"), item.get("path")
        if not isinstance(ident, int) or isinstance(ident, bool) or ident < 0:
            raise ValueError("invalid id")
        if item.get("operation") == "verify-compiled-asset":
            result = verify_compiled_asset(item)
            with LOCK:
                sys.stdout.write(json.dumps(result, separators=(",", ":")) + "\n")
                sys.stdout.flush()
            return
        if item.get("operation") == "verify-stateful-browser":
            result = verify_browser_request(item)
            with LOCK:
                sys.stdout.write(json.dumps(result, separators=(",", ":")) + "\n")
                sys.stdout.flush()
            return
        if item.get("operation") == "native-application-http":
            result=native_application_http(item)
            with LOCK:
                sys.stdout.write(json.dumps(result,separators=(",",":"))+"\n")
                sys.stdout.flush()
            return
        if item.get("operation") == "verify-private-api":
            result = verify_private_api(item)
            with LOCK:
                sys.stdout.write(json.dumps(result, separators=(",", ":")) + "\n")
                sys.stdout.flush()
            return
        if item.get("operation") == "probe-listener":
            # Runner-internal only. Fixed loopback address, bounded polling,
            # no application request or arbitrary destination.
            budget = item.get("timeoutMs")
            if set(item) != {"id", "operation", "timeoutMs"} or not isinstance(budget, int) or isinstance(budget, bool) or not 1 <= budget <= 1000:
                raise ValueError("invalid listener probe")
            until = time.monotonic() + budget / 1000
            listening = False
            while True:
                remaining = until - time.monotonic()
                if remaining <= 0:
                    break
                try:
                    with socket.create_connection(("127.0.0.1", 5173), timeout=min(0.2, remaining)):
                        listening = True
                    break
                except OSError:
                    time.sleep(min(0.1, max(0, until - time.monotonic())))
            with LOCK:
                sys.stdout.write(json.dumps({"id": ident, "listening": listening}, separators=(",", ":")) + "\n")
                sys.stdout.flush()
            return
        if item.get("operation") in ("probe-application-database", "probe-publication-database"):
            publication = item["operation"] == "probe-publication-database"
            deadline = item.get("deadlineMs")
            if set(item) != {"id", "operation", "deadlineMs"} or type(deadline) is not int:
                raise ValueError("invalid database probe")
            remaining = (deadline - time.time_ns() // 1000000) / 1000
            if not 0 < remaining <= (${PUBLICATION_DATABASE_PROBE_WORKER_MS} if publication else ${DATABASE_PROBE_WORKER_MS}) / 1000:
                raise WorkerFailure("deadline")
            database_url = os.environ.get("DATABASE_URL", "")
            ready = False
            if database_url:
                try:
                    result = subprocess.run(["/usr/bin/node", "-e", ${JSON.stringify(STANDALONE_DATABASE_PROBE)}] + (["publication"] if publication else []),
                        cwd="/workspace", env={"NODE_ENV": "production", "DATABASE_URL": database_url},
                        stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=remaining)
                    ready = result.returncode == 0
                except (OSError, subprocess.TimeoutExpired):
                    pass
            with LOCK:
                sys.stdout.write(json.dumps({"id": ident, "databaseReady": ready}, separators=(",", ":")) + "\n")
                sys.stdout.flush()
            return
        if "operation" in item:
            raise ValueError("invalid operation")
        if method not in ("GET", "HEAD", "POST") or not isinstance(path, str) or len(path) > 4096:
            raise ValueError("invalid request")
        if not path.startswith("/") or path.startswith("//") or "\\" in path or "#" in path or any(ord(c) < 32 or ord(c) == 127 for c in path):
            raise ValueError("invalid path")
        raw = item.get("bodyBase64", "")
        if not isinstance(raw, str) or len(raw) > ((MAX_REQUEST + 2) // 3) * 4:
            raise ValueError("invalid body")
        body = base64.b64decode(raw, validate=True)
        if len(body) > MAX_REQUEST or (method != "POST" and body):
            raise ValueError("invalid body")
        supplied = item.get("headers", {})
        if not isinstance(supplied, dict):
            raise ValueError("invalid headers")
        headers = {"Accept": "*/*", "Accept-Encoding": "identity"}
        for key, value in (("accept", "Accept"), ("content-type", "Content-Type")):
            entry = supplied.get(key)
            if entry is not None:
                if not isinstance(entry, str) or len(entry) > 256 or any(ord(c) < 32 or ord(c) > 126 for c in entry):
                    raise ValueError("invalid headers")
                headers[value] = entry
        rpc = item.get("applicationRpc")
        mutation = rpc == "tanstack-json-post-v1"
        deadline = item.get("mutationDeadlineMs")
        def check_mutation_deadline():
            now = time.time_ns() // 1000000
            if not isinstance(deadline, int) or isinstance(deadline, bool) or deadline <= now or deadline > now + 20000:
                raise WorkerFailure("deadline")
        if mutation:
            check_mutation_deadline()
            if method != "POST" or set(supplied) != {"accept", "content-type"} or supplied.get("content-type") != "application/json" or not body or len(body) > 65536 or not re.fullmatch(r"/api/build/projects/[A-Za-z0-9_-]+/preview/preview_[a-f0-9-]+/content/[A-Za-z0-9_-]{32}/_serverFn/[A-Za-z0-9_-]{1,2048}", path):
                raise ValueError("invalid mutation request")
            parsed = json.loads(body.decode("utf-8", errors="strict"))
            if not isinstance(parsed, dict):
                raise ValueError("invalid mutation body")
        elif deadline is not None:
            raise ValueError("unexpected mutation deadline")
        native_rpc = rpc in ("tanstack-json-get-v1", "tanstack-json-post-v1")
        session_scope = item.get("applicationSessionScope")
        session_deadline = item.get("applicationSessionDeadlineMs")
        if native_rpc:
            now = time.time_ns() // 1000000
            if not isinstance(session_scope, str) or not re.fullmatch(r"[a-f0-9]{64}", session_scope) or type(session_deadline) is not int or not now < session_deadline <= now + ${ZOEBUILD_TIMING.privateVerification.rpcSessionRequestMs}:
                raise WorkerFailure("worker_protocol")
            if mutation and session_deadline > deadline:
                raise WorkerFailure("deadline")
        elif "applicationSessionScope" in item or "applicationSessionDeadlineMs" in item:
            raise WorkerFailure("worker_protocol")
        if rpc is not None:
            if not mutation and (rpc != "tanstack-json-get-v1" or method != "GET" or body or set(supplied) != {"accept"} or not re.fullmatch(r"/api/build/projects/[A-Za-z0-9_-]+/preview/preview_[a-f0-9-]+/content/[A-Za-z0-9_-]{32}/_serverFn/[A-Za-z0-9_-]{1,2048}(?:\?payload=[^&]*)?", path)):
                raise ValueError("invalid rpc request")
            headers["Accept"] = "application/x-tss-framed, application/x-ndjson, application/json"
            headers["X-TSR-ServerFn"] = "true"
            # This is a fixed, trusted loopback hop, not a forwarded browser Origin.
            headers["Origin"] = "http://127.0.0.1:5173"
        if native_rpc:
            rpc_session = acquire_rpc_session(session_scope, session_deadline)
            cookie_request = urllib.request.Request("http://127.0.0.1:5173" + path, method=method)
            jar = rpc_session[0]
            jar.clear_expired_cookies()
            jar.add_cookie_header(cookie_request)
            cookie = cookie_request.get_header("Cookie")
            if cookie:
                if len(cookie) > 4096 or any(ord(c) < 32 or ord(c) > 126 for c in cookie):
                    raise WorkerFailure("worker_protocol")
                headers["Cookie"] = cookie
        # A fresh loopback HTTP connection per request; never follow redirects.
        connection = http.client.HTTPConnection("127.0.0.1", 5173, timeout=min(20, rpc_remaining(session_deadline)) if native_rpc else 20)
        upstream_started = time.monotonic_ns()
        try:
            connection.connect()
        except (ConnectionRefusedError, ConnectionResetError, socket.timeout, TimeoutError, OSError):
            raise WorkerFailure("loopback_connection")
        try:
            if mutation:
                check_mutation_deadline()  # Never start an expired queued mutation.
            if native_rpc:
                connection.sock.settimeout(min(20, rpc_remaining(session_deadline)))
            connection.request(method, path, body=body if method == "POST" else None, headers=headers)
            reply = connection.getresponse()
            data = reply.read(MAX_RESPONSE + 1) if method != "HEAD" else b""
        except (socket.timeout, TimeoutError, http.client.HTTPException, OSError):
            raise WorkerFailure("vite_request")
        upstream_ms = max(0, min(20000, round((time.monotonic_ns() - upstream_started) / 1000000, 1)))
        if len(data) > MAX_RESPONSE:
            raise WorkerFailure("vite_response")
        header_type = reply.getheader("Content-Type", "")
        safe_headers = {"content-type": header_type} if isinstance(header_type, str) and 0 < len(header_type) <= 180 else {}
        # No Location or query crosses the worker boundary. This internal
        # classification is consumed only by the isolated health verifier.
        if path == "/api/health" and method == "GET" and 300 <= reply.status < 400:
            locations = reply.headers.get_all("Location", [])
            classification = "unknown"
            if len(locations) == 1 and 0 < len(locations[0]) <= 2048 and "\\" not in locations[0]:
                try:
                    target = urllib.parse.urlsplit(urllib.parse.urljoin("http://127.0.0.1:5173/api/health", locations[0]))
                    if target.scheme in ("http","https") and target.hostname and target.username is None:
                        classification = "same-origin" if (target.scheme,target.hostname,target.port)==("http","127.0.0.1",5173) else "external"
                except ValueError:
                    pass
            safe_headers["health-redirect"] = classification
        if native_rpc:
            flags = reply.headers.get_all("X-TSS-Serialized", [])
            raw_flags = reply.headers.get_all("X-TSS-Raw", [])
            content_types = reply.headers.get_all("Content-Type", [])
            cookies = reply.headers.get_all("Set-Cookie", [])
            # Validate the existing finite JSON RPC protocol before accepting any
            # application cookie. No redirects, raw/framed replies or cookie bytes
            # cross the worker boundary. A failed POST remains uncertain upstream.
            if not (200 <= reply.status < 300 or 400 <= reply.status <= 599) or reply.status in (204, 205) or len(data) > 1048576 or flags != ["true"] or raw_flags or len(content_types) != 1 or not re.fullmatch(r"application/json(?:;\s*charset=utf-8)?", content_types[0], re.I) or len(cookies) > 8 or any(not c or len(c) > 4096 or any(ord(ch) < 32 or ord(ch) > 126 for ch in c) for c in cookies):
                raise WorkerFailure("vite_response")
            def reject_constant(_):
                raise WorkerFailure("vite_response")
            json.loads(data.decode("utf-8", errors="strict"), parse_constant=reject_constant)
            rpc_remaining(session_deadline)
            jar.extract_cookies(CookieResponse(reply.headers), cookie_request)
            jar.clear_expired_cookies()
            if len(jar) > 16 or sum(len(c.name) + len(c.value or "") + len(c.path or "") + len(c.domain or "") for c in jar) > 16384:
                jar.clear()
                raise WorkerFailure("vite_response")
            safe_headers["x-tss-serialized"] = "true"
        result = {"id": ident, "status": reply.status, "headers": safe_headers,
                  "bodyBase64": base64.b64encode(data).decode("ascii"),
                  "upstreamDurationMs": upstream_ms}
    except WorkerFailure as error:
        result = {"id": ident, "error": error.code}
    except ValueError:
        result = {"id": ident, "error": "worker_protocol"}
    except Exception:
        result = {"id": ident, "error": "worker_protocol"}
    finally:
        if connection is not None:
            try: connection.close()
            except Exception: pass
        if rpc_session is not None:
            release_rpc_session(rpc_session)
    with LOCK:
        sys.stdout.write(json.dumps(result, separators=(",", ":")) + "\n")
        sys.stdout.flush()

for line in sys.stdin:
    if len(line) > MAX_LINE:
        continue
    try:
        item = json.loads(line)
        if isinstance(item, dict):
            POOL_ADMISSION.acquire()
            try:
                future = POOL.submit(perform, item)
            except BaseException:
                POOL_ADMISSION.release()
                raise
            future.add_done_callback(release_pool_admission)
    except Exception:
        continue
POOL.shutdown(wait=True)
`;
