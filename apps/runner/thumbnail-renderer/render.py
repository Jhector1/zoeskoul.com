"""Offline renderer v18: isolated artifact, database and bounded commerce verification."""
import asyncio
import base64
import json
import re
import signal
import sys
from urllib.parse import urlsplit
from playwright.async_api import async_playwright, expect

ORIGIN = "http://preview.invalid"
STATEFUL_ORIGIN = "https://preview.invalid"
# The live editor runs on a secure origin. Thumbnail requests remain entirely
# relayed inside the network-disabled browser, but must expose secure-context APIs.
THUMBNAIL_ORIGIN = STATEFUL_ORIGIN
BASE = "/__zoebuild_dev_preview_public_base__/"
MAX_REPLY = 9 * 1024 * 1024
MAX_COMPILED_ASSET = 67108864
COMPILED_ASSET_CHUNK = 65535
MAX_JPEG = 512 * 1024
MAX_CHECK_STEPS = 16
# Timing constants projected by sync-zoebuild-resource-consumers.mjs.
CHECK_TIMEOUT_MS = 2500
VERIFICATION_BASE_SECONDS = 70
VERIFICATION_STEP_SECONDS = 3
PRE_HANDSHAKE_ALARM_SECONDS = 45
DEBUG_ALARM_SECONDS = 230
# Keep the existing global renderer alarm. Only read-only assertions can
# observe a pending stateful RPC beyond their ordinary quiet window.
STATEFUL_ASSERTION_LIMIT_SECONDS = 20


class RequestProgress:
    def __init__(self):
        self.pending = 0
        self.epoch = 0

    async def quiet(self):
        # All work remains bounded by the existing outer renderer alarm.
        deadline = asyncio.get_running_loop().time() + STATEFUL_ASSERTION_LIMIT_SECONDS
        while True:
            epoch = self.epoch
            remaining = deadline - asyncio.get_running_loop().time()
            if remaining < 0.10:
                raise asyncio.TimeoutError("relay quiet deadline")
            await asyncio.sleep(0.10)
            if asyncio.get_running_loop().time() >= deadline:
                raise asyncio.TimeoutError("relay quiet deadline")
            if not self.pending and self.epoch == epoch:
                return

    def begin(self):
        self.pending += 1
        self.epoch += 1

    def end(self):
        self.pending -= 1
        self.epoch += 1


class RelayLifecycle(RequestProgress):
    """One terminal boundary for all admitted routes; no new wire protocol."""
    def __init__(self):
        super().__init__()
        self.sealed = False
        self.poisoned = False

    async def exchange(self, reader, frame):
        # Caller holds the original single-flight lock. A cancelled or
        # incomplete exchange cannot authorize any later wire message.
        if self.sealed or self.poisoned:
            raise ValueError("relay closed")
        try:
            return await read_relay_reply(reader, frame)
        except BaseException:
            self.poisoned = True
            raise

    async def route(self, route, handler):
        if self.sealed:
            await route.abort()
            return
        self.begin()
        try:
            await handler(route)
        finally:
            self.end()

    async def seal(self):
        mark("relay_drain_start")
        await self.quiet()
        # No await between the stable observation and closing admission.
        if self.poisoned:
            raise ValueError("relay framing unverified")
        self.sealed = True
        mark("relay_drain_complete")


class StatefulRpcProgress(RequestProgress):
    def __init__(self):
        super().__init__()
        self.responses = 0
        self.post_success = 0
        self.post_failure = 0
        self.last_status = 0

    def response(self, method, status):
        self.responses += 1
        self.last_status = status
        if method == "POST":
            if 200 <= status < 300:
                self.post_success += 1
            else:
                self.post_failure += 1

    async def failure_observation(self, page, context, origin, document_paths):
        # Only a route already in the test plan may be returned. Never export
        # cookies, text, DOM, screenshots, URLs with queries, or response data.
        route = next((p for p in document_paths if page.url == origin + p), None)
        try:
            cookies = len(await asyncio.wait_for(context.cookies(origin), 1))
        except Exception:
            cookies = None
        return {"route": route, "cookieCount": min(cookies, 192) if cookies is not None else None,
                "pendingRpc": min(self.pending, 192), "rpcResponses": min(self.responses, 192),
                "postSuccess": min(self.post_success, 192), "postFailure": min(self.post_failure, 192),
                "lastRpcStatus": self.last_status}


async def execute_stateful_check(frame, step, origin, progress):
    if not step["op"].startswith("assert-"):
        # A dependent navigation must not cancel an in-flight registration or
        # login request. Wait before AND after mutations, never replay them.
        await progress.quiet()
        result = await execute_check(frame, step, origin)
        if step["op"] in ("click", "select", "fill"):
            await progress.quiet()
        return result

    async def observe():
        while True:
            epoch = progress.epoch
            try:
                return await execute_check(frame, step, origin)
            except (AssertionError, ValueError):
                # Another observation is justified only by an in-flight
                # authenticated RPC or progress during this quiet window.
                if not progress.pending and progress.epoch == epoch:
                    raise

    await asyncio.wait_for(observe(), STATEFUL_ASSERTION_LIMIT_SECONDS)


def verification_alarm_seconds(checks):
    # Called only after the bounded, validated handshake. Keep thumbnail and
    # pre-handshake limits unchanged. One finite alarm, never reset per step.
    count = len(checks) if checks is not None else 0
    if not 0 <= count <= MAX_CHECK_STEPS:
        raise ValueError("checks")
    return VERIFICATION_BASE_SECONDS + VERIFICATION_STEP_SECONDS * count

HOST = "/__zoe_verification_host__"
SANDBOX = "allow-scripts allow-forms"
# Match reactPreviewDevelopmentContentPolicy.ts; parity test pins this boundary.
DOCUMENT_CSP = f"sandbox {SANDBOX}; default-src 'self' data: blob:; script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' data:; connect-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'"
HOST_DOCUMENT = f'<!doctype html><html><body style="margin:0"><iframe title="Candidate" sandbox="{SANDBOX}" src="/" style="width:100vw;height:100vh;border:0"></iframe></body></html>'


def direct_document_csp(commerce=False):
    image_sources = "'self' data: blob:" + (" https://cdn.shopify.com" if commerce else "")
    return f"default-src 'self' data: blob:; script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:; style-src 'self' 'unsafe-inline'; img-src {image_sources}; font-src 'self' data:; connect-src 'self'; frame-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"


def parse_direct_verification(envelope):
    if not isinstance(envelope, dict) or envelope.get("kind") != "verify-direct":
        raise ValueError("handshake")
    if set(envelope) not in ({"kind", "stateful", "commerce"}, {"kind", "stateful", "commerce", "checks"}):
        raise ValueError("handshake")
    stateful, commerce = envelope["stateful"], envelope["commerce"]
    if type(stateful) is not bool or type(commerce) is not bool or not (stateful or commerce):
        raise ValueError("handshake")
    if stateful and "checks" not in envelope:
        raise ValueError("handshake")
    return stateful, commerce, parse_checks(envelope["checks"]) if "checks" in envelope else None


async def relay_frame(reader):
    raw = await reader.readline()
    if not raw or len(raw) > MAX_REPLY or not raw.endswith(b"\n"):
        raise ValueError("relay")
    return json.loads(raw)


async def read_relay_reply(reader, frame):
    # Caller owns the existing single-flight lock. No independent relay or retry.
    send(frame)
    reply = await relay_frame(reader)
    if isinstance(reply, dict) and "compiledAssetBytes" in reply:
        size = reply["compiledAssetBytes"]
        if (frame.get("kind") != "get" or set(reply) != {"status", "contentType", "compiledAssetBytes"}
            or reply["status"] != 200 or type(size) is not int or not 0 < size <= MAX_COMPILED_ASSET
            or not isinstance(reply["contentType"], str) or not 0 < len(reply["contentType"]) <= 180
            or any(ord(ch) < 32 or ord(ch) > 126 for ch in reply["contentType"])):
            raise ValueError("compiled asset header")
        # The renderer owns the one bounded asset body required by Playwright;
        # no full-size Base64 frame or additional whole-file decode in Runner.
        body = bytearray(size)
        offset = 0
        while offset < size:
            part = await relay_frame(reader)
            expected = min(COMPILED_ASSET_CHUNK, size - offset)
            if (not isinstance(part, dict) or set(part) != {"bodyBase64"} or not isinstance(part["bodyBase64"], str)
                or len(part["bodyBase64"]) != ((expected + 2) // 3) * 4):
                raise ValueError("compiled asset chunk")
            chunk = base64.b64decode(part["bodyBase64"], validate=True)
            if len(chunk) != expected or base64.b64encode(chunk).decode("ascii") != part["bodyBase64"]:
                raise ValueError("compiled asset chunk")
            body[offset:offset + expected] = chunk
            offset += expected
        return {"status": 200, "contentType": reply["contentType"], "compiledBody": bytes(body)}
    return reply


def check_route(path):
    return isinstance(path, str) and len(path) <= 240 and re.fullmatch(r"/(?:[A-Za-z0-9_-]+(?:/[A-Za-z0-9_-]+)*/?)?", path) is not None and not re.match(r"/(?:api|_serverfn|__zoe_verification_host__)(?:/|$)", path, re.I)


def check_text(value, limit, empty=False):
    return isinstance(value, str) and len(value.encode("utf-16-le")) // 2 <= limit and (empty or bool(value.strip())) and not re.search(r"[\x00-\x1f\x7f]", value)


def parse_checks(value):
    if not isinstance(value, list) or not 1 <= len(value) <= MAX_CHECK_STEPS:
        raise ValueError("checks")
    for step in value:
        if not isinstance(step, dict):
            raise ValueError("check")
        op, keys = step.get("op"), set(step)
        if op in ("navigate", "assert-route") and keys == {"op", "path"} and check_route(step["path"]):
            continue
        if op in ("click", "assert-role") and keys == {"op", "role", "name"} and step["role"] in ("button", "link", "checkbox", "radio", "tab") and check_text(step["name"], 160):
            continue
        if op in ("fill", "select", "assert-value") and keys == {"op", "label", "value"} and check_text(step["label"], 160) and check_text(step["value"], 256, True):
            continue
        if op == "assert-text" and keys == {"op", "text"} and check_text(step["text"], 200):
            continue
        raise ValueError("check")
    if not any(s["op"].startswith("assert-") for s in value) or len(json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode()) > 8192:
        raise ValueError("checks")
    return value


def parse_handshake(ack):
    if ack == b'{"kind":"start"}\n':
        return False, None
    if not ack.endswith(b"\n") or len(ack) > 8224:
        raise ValueError("handshake")
    message = json.loads(ack)
    if not isinstance(message, dict) or message.get("kind") != "verify" or set(message) not in ({"kind"}, {"kind", "checks"}):
        raise ValueError("handshake")
    return True, parse_checks(message["checks"]) if "checks" in message else None


def relay_headers(content_type, verification):
    if not verification:
        return {"Content-Type": content_type}
    headers = {"Content-Type": content_type, "Access-Control-Allow-Origin": "*", "Cross-Origin-Resource-Policy": "cross-origin",
               "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "Cache-Control": "private, no-store, max-age=0"}
    if content_type.split(";", 1)[0].strip().lower() == "text/html":
        headers["Content-Security-Policy"] = DOCUMENT_CSP
        headers["X-Frame-Options"] = "SAMEORIGIN"
    return headers


async def execute_check(frame, step, origin=ORIGIN):
    op = step["op"]
    if op == "navigate":
        response = await frame.goto(origin + step["path"], wait_until="load", timeout=CHECK_TIMEOUT_MS)
        if response is None or not response.ok or frame.url != origin + step["path"]:
            raise ValueError("navigation")
    elif op == "click":
        await frame.get_by_role(step["role"], name=step["name"], exact=True).click(timeout=CHECK_TIMEOUT_MS)
    elif op == "fill":
        await frame.get_by_label(step["label"], exact=True).fill(step["value"], timeout=CHECK_TIMEOUT_MS)
    elif op == "select":
        await frame.get_by_label(step["label"], exact=True).select_option(value=step["value"], timeout=CHECK_TIMEOUT_MS)
    elif op == "assert-role":
        # An assertion checks existence, not uniqueness. Filter visibility
        # before selecting a match so hidden duplicates cannot mask a visible
        # match or satisfy the assertion. Actions remain strictly unique.
        await expect(frame.get_by_role(step["role"], name=step["name"], exact=True).filter(visible=True).first).to_be_visible(timeout=CHECK_TIMEOUT_MS)
    elif op == "assert-text":
        await expect(frame.get_by_text(step["text"], exact=True).filter(visible=True).first).to_be_visible(timeout=CHECK_TIMEOUT_MS)
    elif op == "assert-value":
        await expect(frame.get_by_label(step["label"], exact=True)).to_have_value(step["value"], timeout=CHECK_TIMEOUT_MS)
    elif op == "assert-route":
        end = asyncio.get_running_loop().time() + CHECK_TIMEOUT_MS / 1000
        while frame.url != origin + step["path"] and asyncio.get_running_loop().time() < end:
            await asyncio.sleep(0.05)
        if frame.url != origin + step["path"]:
            raise ValueError("route")
    else:
        raise ValueError("check")



def send(value):
    print(json.dumps(value, separators=(",", ":")), flush=True)


def mark(phase):
    print("ZOE_FIXTURE_STAGE=" + phase, file=sys.stderr, flush=True)


def mark_browser_step(index, state):
    if type(index) is not int or not 0 <= index < MAX_CHECK_STEPS or state not in ("running", "completed", "failed"):
        raise ValueError("browser activity marker")
    print(f"ZOE_BROWSER_STEP={index}:{state}", file=sys.stderr, flush=True)


def relay_path(url, method, is_navigation, verification=False, document_paths=None):
    u = urlsplit(url)
    expected_origin = ORIGIN if verification else THUMBNAIL_ORIGIN
    expected = urlsplit(expected_origin)
    if (u.scheme, u.netloc) != (expected.scheme, expected.netloc) or method != "GET" or u.path.startswith("//"):
        return None
    navigation_url = expected_origin + "/"
    if is_navigation and url != navigation_url:
        if not verification or not document_paths or u.path not in document_paths or url != ORIGIN + u.path:
            return None
    relative = u.path[len(BASE):] if not verification and u.path.startswith(BASE) else u.path.lstrip("/")
    if u.query:
        relative += "?" + u.query
    return relative if len(relative) <= 4096 else None


def missing_resource_blocks_capture(verification, resource_type):
    # Thumbnails are visual snapshots, not functional verification. Missing
    # passive images/fonts can degrade appearance but do not prove the
    # document is unusable. Preserve strict document/script/CSS and relay checks.
    return verification or resource_type in ("document", "script", "stylesheet")


def skip_thumbnail_playback(verification, resource_type):
    # A still capture needs the poster/image, not the audio/video stream.
    # Never omit resources from functional or publication verification.
    return not verification and resource_type == "media"


def relay_accept(resource_type):
    # Match the existing authenticated preview's two-value Accept contract.
    # CSS imported as a JS module must retain */*, not text/css.
    return "text/css" if resource_type == "stylesheet" else "*/*"


def stylesheet_mime_ok(resource_type, content_type):
    return resource_type != "stylesheet" or (
        isinstance(content_type, str) and content_type.split(";", 1)[0].strip().lower() == "text/css"
    )


# Fixed priority: infrastructure/relay problems take precedence over source-like evidence.
# Never send URLs, headers, page content, exception text or arbitrary messages.
BROWSER_FAILURE_PRIORITY = (
    "BROWSER_RELAY_FAILURE",
    "BROWSER_POLICY_NAVIGATION", "BROWSER_POLICY_METHOD", "BROWSER_POLICY_ENDPOINT", "BROWSER_POLICY_REQUEST_SHAPE",
    "BROWSER_NAVIGATION_UNVERIFIED",
    "BROWSER_REQUEST_POLICY_BLOCKED", "BROWSER_WEBSOCKET_BLOCKED",
    "BROWSER_EXTERNAL_RESOURCE_BLOCKED", "BROWSER_RESOURCE_UNAVAILABLE",
    "BROWSER_RESOURCE_CONTENT_TYPE", "BROWSER_HYDRATION_MISMATCH", "BROWSER_PAGE_EXCEPTION", "BROWSER_DOCUMENT_INCOMPLETE",
)


def browser_failure_code(codes):
    return next((code for code in BROWSER_FAILURE_PRIORITY if code in codes), None)


def is_hydration_diagnostic(text):
    # Only recognizable hydration diagnostics, never arbitrary console errors.
    # Production React reports minified error 418; development reports text.
    return isinstance(text, str) and bool(re.search(
        r"(?:A tree hydrated but some attributes of the server rendered HTML|Hydration failed because the server rendered|Text content does not match server-rendered HTML|Minified React error #418(?:[;\s]|$))", text, re.I))


def thumbnail_exception_category(error):
    # Fixed classifications only; never emit arbitrary exception text, stack,
    # URLs or application data. Classification is diagnostic, not permission.
    text = str(error)[:2048]
    if is_hydration_diagnostic(text):
        return "hydration"
    if re.search(r"(?:crypto\.randomUUID|crypto\.subtle|secure context|insecure context)", text, re.I):
        return "secure-context-api"
    if re.search(r"(?:Failed to fetch dynamically imported module|Importing a module script failed|Failed to resolve module specifier|does not provide an export)", text, re.I):
        return "module-load"
    if re.search(r"(?:WebSocket|vite.*connection)", text, re.I):
        return "websocket"
    if re.search(r"(?:is not defined|Cannot access .* before initialization)", text, re.I):
        return "reference"
    if re.search(r"(?:is not a function|Cannot read properties of|Cannot set properties of)", text, re.I):
        return "type"
    return "other"


def blocked_request_code(url, method="GET", navigation=False):
    # Classify a request that has ALREADY been denied. Never return its URL,
    # headers, query, credentials, or body, and never use this to admit traffic.
    parsed = urlsplit(url)
    if (parsed.scheme, parsed.netloc) != ("http", "preview.invalid"):
        return "BROWSER_EXTERNAL_RESOURCE_BLOCKED"
    if method != "GET":
        return "BROWSER_POLICY_METHOD"
    if navigation:
        return "BROWSER_POLICY_NAVIGATION"
    return "BROWSER_POLICY_REQUEST_SHAPE"


# Interactive debugging uses the same offline context and relay. No raw scripts,
# arbitrary URLs, cookie values, or file system actions cross this boundary.
DEBUG_KEYS = {"Enter", "Escape", "Tab", "ArrowDown", "ArrowUp", "Space"}


def parse_debug_command(value, document_paths):
    if not isinstance(value, dict) or set(value) != {"kind", "sequence", "command"} or value["kind"] != "debug-command" or type(value["sequence"]) is not int or not 0 <= value["sequence"] < 192:
        raise ValueError("debug command envelope")
    command = value["command"]
    if not isinstance(command, dict):
        raise ValueError("debug command")
    op = command.get("op")
    if op in ("snapshot", "screenshot", "reload", "close") and set(command) == {"op"}:
        return command
    if op == "press" and set(command) == {"op", "key"} and command["key"] in DEBUG_KEYS:
        return command
    if op == "resize" and set(command) == {"op", "width", "height"} and all(type(command[k]) is int and 320 <= command[k] <= 1600 for k in ("width", "height")):
        return command
    if op == "wait" and set(command) == {"op", "ms"} and type(command["ms"]) is int and 0 <= command["ms"] <= 2000:
        return command
    if op == "scroll" and set(command) == {"op", "deltaY"} and type(command["deltaY"]) is int and -2000 <= command["deltaY"] <= 2000:
        return command
    parse_checks([command, {"op":"assert-route", "path":"/"}])
    if op in ("navigate", "assert-route") and command["path"] not in document_paths:
        raise ValueError("debug route denied")
    return command


async def debug_observe(page, context, progress, origin, document_paths, *, screenshot=False):
    # Visible text and accessibility snapshot, not raw HTML or cookies. This
    # content (including accessible form values) can contain application data: never wire this to a copied
    # customer database without a separate privacy/authorization boundary.
    state = await progress.failure_observation(page, context, origin, document_paths)
    text = await page.evaluate("""() => { const body = document.body; return body ? body.innerText.slice(0, 1600) : ''; }""")
    accessibility = (await page.locator("body").aria_snapshot(timeout=2000))[:800]
    # A screenshot masks input fields, but does not guarantee removal of all
    # sensitive application content. This API is for synthetic fixtures only.
    jpeg = None
    if screenshot:
        raw = await page.screenshot(type="jpeg", quality=60, animations="disabled", timeout=5000,
                                    mask=[page.locator("input, textarea, [contenteditable]")])
        if 0 < len(raw) <= MAX_JPEG:
            jpeg = base64.b64encode(raw).decode("ascii")
    return {"state":state, "text":text[:1600], "accessibility":accessibility, "jpeg":jpeg, "viewport":page.viewport_size}


async def debug_session(page, context, progress, origin, document_paths, lock, reader, browser_failures, relay_lifecycle):
    sequence = 0
    outcome = "ready"
    screenshot = False
    while True:
        await progress.quiet()
        await relay_lifecycle.quiet()
        observation = await debug_observe(page, context, progress, origin, document_paths, screenshot=screenshot)
        async with lock:
            if relay_lifecycle.poisoned:
                raise ValueError("relay framing unverified")
            send({"kind":"debug-observation", "sequence":sequence, "outcome":outcome,
                  "diagnostics":sorted(browser_failures), **observation})
            raw = await reader.readline()
            if not raw or len(raw) > 8192 or not raw.endswith(b"\n"):
                raise ValueError("debug reply")
            reply = json.loads(raw)
            command = parse_debug_command(reply, document_paths)
            if reply["sequence"] != sequence:
                raise ValueError("debug sequence")
            if command["op"] == "close":
                # Host has closed debug admission. No queued route may send
                # another request after this command.
                relay_lifecycle.sealed = True
                if relay_lifecycle.poisoned:
                    raise ValueError("relay framing unverified")
                return {"kind":"debug-closed", "sequence":sequence}
        op = command["op"]
        sequence += 1
        screenshot = op == "screenshot"
        outcome = "ok"
        try:
            if op in ("snapshot", "screenshot"):
                pass
            elif op == "reload":
                response = await page.reload(wait_until="load", timeout=CHECK_TIMEOUT_MS)
                if response is None or not response.ok:
                    raise ValueError("reload")
            elif op == "press":
                await page.keyboard.press(command["key"])
            elif op == "wait":
                await asyncio.sleep(command["ms"] / 1000)
            elif op == "scroll":
                await page.mouse.wheel(0, command["deltaY"])
            elif op == "resize":
                await page.set_viewport_size({"width":command["width"], "height":command["height"]})
            else:
                await execute_stateful_check(page, command, origin, progress)
        except Exception:
            # No mutation is ever replayed. The caller receives the observation
            # and chooses its next action; this result is not verification.
            outcome = "action-failed"


async def render():
    signal.alarm(PRE_HANDSHAKE_ALARM_SECONDS)
    mark("python_started")
    # One bounded stdin reader; no synchronous pipe reads inside browser callbacks.
    loop = asyncio.get_running_loop()
    reader = asyncio.StreamReader(limit=MAX_REPLY)
    transport, _ = await loop.connect_read_pipe(lambda: asyncio.StreamReaderProtocol(reader), sys.stdin.buffer)
    try:
        mark("compiled_asset_chunks_v1")
        send({"kind": "ready"})
        ack = await asyncio.wait_for(reader.readline(), 5)
        stateful = False
        commerce = False
        debug = False
        envelope = None
        if ack.endswith(b"\n") and len(ack) <= 8224:
            envelope = json.loads(ack)
            if isinstance(envelope, dict) and envelope.get("kind") == "debug-stateful":
                debug = True
                if set(envelope) != {"kind", "checks"}:
                    raise ValueError("handshake")
                stateful, verification, checks = True, True, parse_checks(envelope["checks"])
            elif isinstance(envelope, dict) and envelope.get("kind") == "verify-direct":
                stateful, commerce, checks = parse_direct_verification(envelope)
                verification = True
        if not stateful and not commerce:
            verification, checks = parse_handshake(ack)
        origin = STATEFUL_ORIGIN if stateful or commerce else ORIGIN if verification else THUMBNAIL_ORIGIN
        if verification:
            signal.alarm(DEBUG_ALARM_SECONDS if debug else verification_alarm_seconds(checks))
        # Runner's development reader serves the application-local root, and
        # native preview also opens /. Giving hydration the old capability
        # marker as location.pathname makes SSR and the browser disagree.
        # Preserve the legacy marker only as a subresource relay alias.
        navigation_url = origin + "/"
        document_paths = {"/", *(step["path"] for step in checks or [] if step["op"] in ("navigate", "assert-route"))}
        mark("ready_acknowledged")
        lock = asyncio.Lock()
        relay_lifecycle = RelayLifecycle()
        async with async_playwright() as p:
            mark("chromium_launch")
            browser = await p.chromium.launch(executable_path="/usr/bin/chromium", headless=True, chromium_sandbox=True,
                args=["--disable-dev-shm-usage", "--disable-background-networking"])
            try:
                mark("context_create")
                context = await browser.new_context(viewport={"width": 1280, "height": 720}, device_scale_factor=1,
                    service_workers="block", accept_downloads=False)
                failed = False
                websocket_seen = False
                browser_failures = set()

                def fail_browser(code):
                    nonlocal failed
                    failed = True
                    browser_failures.add(code)

                page = None
                rpc_progress = StatefulRpcProgress()
                commerce_pending = 0
                commerce_success = False
                async def relay(route):
                    nonlocal failed, commerce_pending, commerce_success
                    req = route.request
                    if skip_thumbnail_playback(verification, req.resource_type):
                        await route.abort()
                        return
                    if commerce:
                        u = urlsplit(req.url)
                        local = (u.scheme, u.netloc) == ("https", "preview.invalid")
                        read = local and u.path == "/.well-known/zoebuild/commerce" and not u.query and not u.fragment and req.method == "POST" and req.resource_type in ("fetch", "xhr") and not req.is_navigation_request() and req.frame == page.main_frame
                        image = (u.scheme, u.netloc) == ("https", "cdn.shopify.com") and u.path.startswith("/s/files/") and not u.fragment and req.method == "GET" and req.resource_type == "image" and not req.is_navigation_request() and req.frame == page.main_frame
                        if read or image:
                            commerce_pending += 1
                            rpc_progress.begin()
                            try:
                                if read:
                                    headers = await req.all_headers()
                                    body = req.post_data_buffer or b""
                                    if headers.get("content-type", "").split(";", 1)[0].strip().lower() != "application/json" or not 0 < len(body) <= 16384:
                                        raise ValueError("commerce body")
                                    frame = {"kind":"commerce-read","bodyBase64":base64.b64encode(body).decode("ascii")}
                                else:
                                    if len(req.url)>2048:
                                        raise ValueError("image URL")
                                    frame = {"kind":"commerce-image","url":req.url}
                                async with lock:
                                    response = await relay_lifecycle.exchange(reader, frame)
                                    if set(response) != {"status","contentType","bodyBase64"} or response["status"] != 200:
                                        raise ValueError("commerce reply")
                                    mime = response["contentType"]
                                    if (read and mime != "application/json") or (image and mime not in ("image/jpeg","image/png","image/webp","image/gif","image/avif")):
                                        raise ValueError("commerce mime")
                                    data = base64.b64decode(response["bodyBase64"],validate=True)
                                    if not 0<len(data)<=(2*1024*1024 if read else 3*1024*1024):
                                        raise ValueError("commerce reply size")
                                await route.fulfill(status=200,headers={"Content-Type":mime,"Cache-Control":"no-store","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer"},body=data)
                                if read:
                                    commerce_success = True
                            except Exception:
                                fail_browser("BROWSER_RELAY_FAILURE"); await route.abort()
                            finally:
                                commerce_pending -= 1
                                rpc_progress.end()
                            return
                        if not local:
                            fail_browser("BROWSER_EXTERNAL_RESOURCE_BLOCKED"); await route.abort(); return
                        if not stateful and (req.method != "GET" or re.match(r"/(?:api|_serverfn|\.well-known)(?:/|$)",u.path,re.I) or (req.is_navigation_request() and (req.frame != page.main_frame or u.path not in document_paths or u.query))):
                            fail_browser("BROWSER_POLICY_METHOD" if req.method != "GET" else
                                         "BROWSER_POLICY_ENDPOINT" if re.match(r"/(?:api|_serverfn|\.well-known)(?:/|$)",u.path,re.I) else
                                         "BROWSER_POLICY_NAVIGATION"); await route.abort(); return
                        relative=u.path.lstrip("/")+("?"+u.query if u.query else "")
                    if stateful:
                        # Fresh context, fixed virtual HTTPS origin, no real network.
                        # Only app-generated cookies from this context can cross.
                        u = urlsplit(req.url)
                        if (u.scheme, u.netloc) != ("https", "preview.invalid"):
                            fail_browser("BROWSER_EXTERNAL_RESOURCE_BLOCKED"); await route.abort(); return
                        relative = u.path.lstrip("/") + ("?" + u.query if u.query else "")
                        rpc = re.fullmatch(r"_serverFn/[a-f0-9]{64}(?:\?payload=[^&#]*)?", relative) is not None
                        document = req.is_navigation_request()
                        if document and (req.frame != page.main_frame or req.method != "GET" or u.path not in document_paths or u.query):
                            fail_browser("BROWSER_POLICY_METHOD" if req.method != "GET" else "BROWSER_POLICY_NAVIGATION"); await route.abort(); return
                        if rpc or document:
                            if req.method not in ("GET", "POST") or len(relative) > 4096:
                                fail_browser("BROWSER_POLICY_METHOD" if req.method not in ("GET", "POST") else "BROWSER_POLICY_REQUEST_SHAPE"); await route.abort(); return
                            if rpc:
                                rpc_progress.begin()
                            try:
                                headers = await req.all_headers()
                                body = req.post_data_buffer or b""
                                if len(body) > 65536:
                                    raise ValueError("body")
                                async with lock:
                                    response = await relay_lifecycle.exchange(reader, {"kind":"browser-request","path":relative,"method":req.method,"accept":headers.get("accept", "*/*"),"contentType":headers.get("content-type", ""),"cookie":headers.get("cookie", ""),"bodyBase64":base64.b64encode(body).decode("ascii")})
                                    if set(response) != {"status", "headers", "bodyBase64", "setCookies"}:
                                        raise ValueError("response")
                                    data = base64.b64decode(response["bodyBase64"], validate=True)
                                    safe = dict(response["headers"])
                                    safe.update({"Cache-Control":"no-store", "Referrer-Policy":"no-referrer", "X-Content-Type-Options":"nosniff"})
                                    if document:
                                        safe["Content-Security-Policy"] = direct_document_csp(commerce=commerce)
                                    if response["setCookies"]:
                                        safe["Set-Cookie"] = "\n".join(response["setCookies"])
                                    await route.fulfill(status=response["status"], headers=safe, body=data)
                                    if rpc:
                                        rpc_progress.response(req.method, response["status"])
                            except Exception:
                                fail_browser("BROWSER_RELAY_FAILURE"); await route.abort()
                            finally:
                                if rpc:
                                    rpc_progress.end()
                            return
                        if req.method != "GET" or re.match(r"(?:api|_serverfn|\.well-known)(?:/|$)",relative,re.I):
                            fail_browser("BROWSER_POLICY_METHOD" if req.method != "GET" else "BROWSER_POLICY_ENDPOINT"); await route.abort(); return
                    if verification and not stateful and not commerce and req.is_navigation_request() and req.frame.parent_frame is None:
                        # The trusted wrapper is not application data and never
                        # forwarded to the runtime. Only the original main frame.
                        if page is not None and req.frame == page.main_frame and req.method == "GET" and req.url == ORIGIN + HOST:
                            await route.fulfill(status=200, headers={"Content-Type":"text/html", "Content-Security-Policy":"default-src 'none'; frame-src 'self'; style-src 'unsafe-inline'", "Referrer-Policy":"no-referrer"}, body=HOST_DOCUMENT)
                            return
                        fail_browser("BROWSER_POLICY_METHOD" if req.method != "GET" else "BROWSER_POLICY_NAVIGATION")
                        await route.abort(); return
                    relative = relative if stateful or commerce else relay_path(req.url, req.method, req.is_navigation_request(), verification, document_paths)
                    # Preserve the exact raw search (including ?q=) for the
                    # host's shared public-media policy. Never fold // into /.
                    if relative is None or urlsplit(req.url).path.startswith("//"):
                        if verification: fail_browser(blocked_request_code(req.url, req.method, req.is_navigation_request()))
                        await route.abort(); return
                    try:
                        # Preserve exactly one in-flight GET/reply; no protocol multiplexing.
                        async with lock:
                            response = await relay_lifecycle.exchange(reader, {"kind": "get", "path": relative, "accept": relay_accept(req.resource_type)})
                            if response.get("status") != 200:
                                if missing_resource_blocks_capture(verification, req.resource_type):
                                    fail_browser("BROWSER_RESOURCE_UNAVAILABLE")
                                elif not verification and req.resource_type in ("image", "font"):
                                    mark("thumbnail_passive_resource_missing")
                                await route.abort(); return
                            if not stylesheet_mime_ok(req.resource_type, response.get("contentType")):
                                fail_browser("BROWSER_RESOURCE_CONTENT_TYPE")
                                mark("stylesheet_mime_rejected")
                                await route.abort(); return
                            body = response.pop("compiledBody") if "compiledBody" in response else base64.b64decode(response["bodyBase64"], validate=True)
                            headers=relay_headers(response["contentType"], verification)
                            if commerce and response["contentType"].split(";",1)[0].strip().lower()=="text/html":
                                # Direct isolated page, like stateful verification. No
                                # browser network, frames, forms or arbitrary connect.
                                headers["Content-Security-Policy"]=direct_document_csp(commerce=True)
                            await route.fulfill(status=200, headers=headers, body=body)
                            del body
                    except Exception:
                        fail_browser("BROWSER_RELAY_FAILURE")
                        try:
                            await route.abort()
                        except Exception:
                            pass
                async def block_websocket(ws):
                    nonlocal failed, websocket_seen
                    first = not websocket_seen
                    websocket_seen = True
                    if verification: fail_browser("BROWSER_WEBSOCKET_BLOCKED")
                    if first:
                        mark("websocket_callback_entered")
                    try:
                        await asyncio.wait_for(ws.close(), 5)
                        if first:
                            mark("websocket_closed")
                    except Exception:
                        fail_browser("BROWSER_RELAY_FAILURE")
                async def tracked_relay(route):
                    try:
                        await relay_lifecycle.route(route, relay)
                    except Exception:
                        if not relay_lifecycle.sealed:
                            fail_browser("BROWSER_RELAY_FAILURE")
                            try:
                                await route.abort()
                            except Exception:
                                pass
                mark("route_registration")
                await context.route("**/*", tracked_relay)
                await context.route_web_socket("**/*", block_websocket)
                mark("page_create")
                page = await asyncio.wait_for(context.new_page(), 12)
                thumbnail_exception_reported = False
                def page_error(error):
                    nonlocal thumbnail_exception_reported
                    if not verification and not thumbnail_exception_reported:
                        thumbnail_exception_reported = True
                        mark("thumbnail_exception_" + thumbnail_exception_category(error))
                    fail_browser("BROWSER_HYDRATION_MISMATCH" if verification and is_hydration_diagnostic(str(error)) else "BROWSER_PAGE_EXCEPTION")
                def console_message(message):
                    if verification and message.type in ("error", "warning") and is_hydration_diagnostic(message.text):
                        fail_browser("BROWSER_HYDRATION_MISMATCH")
                page.on("pageerror", page_error)
                page.on("console", console_message)
                mark("navigation_start")
                try:
                    response = await page.goto(ORIGIN + HOST if verification and not stateful and not commerce else navigation_url, wait_until="load", timeout=30000)
                    if response is None or not response.ok:
                        raise ValueError("document")
                    mark("navigation_return")
                    await page.wait_for_timeout(900)
                    target = page
                    if verification and not stateful and not commerce:
                        children = page.main_frame.child_frames
                        if page.url != ORIGIN + HOST or len(children) != 1:
                            raise ValueError("frame")
                        target = children[0]
                    if target.url != navigation_url:
                        raise ValueError("navigation")
                    visible = await target.locator("body").is_visible()
                    content = await target.evaluate("Boolean(document.body.innerText.trim() || document.querySelector('canvas,svg,img,video'))")
                except Exception:
                    if not verification:
                        raise
                    fail_browser("BROWSER_NAVIGATION_UNVERIFIED")
                    visible = content = False
                if debug:
                    if not visible or not content:
                        fail_browser("BROWSER_DOCUMENT_INCOMPLETE")
                    return await debug_session(page, context, rpc_progress, origin, document_paths, lock, reader, browser_failures, relay_lifecycle)
                if verification:
                    if not visible or not content:
                        fail_browser("BROWSER_DOCUMENT_INCOMPLETE")
                    failed_step = None
                    if checks and not failed:
                        mark("functional_checks_start")
                        for index, step in enumerate(checks):
                            mark_browser_step(index, "running")
                            try:
                                if stateful or commerce:
                                    await execute_stateful_check(target, step, origin, rpc_progress)
                                else:
                                    await execute_check(target, step, origin)
                            except Exception:
                                failed_step = index
                                mark_browser_step(index, "failed")
                                break
                            if failed:
                                mark_browser_step(index, "failed")
                                break
                            mark_browser_step(index, "completed")
                        # Capture uncaught errors queued by the final event handler.
                        await page.wait_for_timeout(250)
                        mark("functional_checks_complete")
                    if commerce:
                        # Wait for the actual bounded commerce relay, not a
                        # simulated catalog or a successful empty DOM.
                        until=asyncio.get_running_loop().time()+20
                        while (commerce_pending or not commerce_success) and not failed and asyncio.get_running_loop().time()<until:
                            await page.wait_for_timeout(100)
                        await page.wait_for_timeout(250)
                        if commerce_pending or not commerce_success:
                            fail_browser("BROWSER_RELAY_FAILURE")
                    await relay_lifecycle.seal()
                    code = browser_failure_code(browser_failures)
                    if code:
                        return {"kind": "verification-rejected", "code": code}
                    elif failed:
                        return {"kind": "failed"}
                    elif failed_step is not None:
                        rejection = {"kind": "verification-rejected", "code": "BROWSER_FUNCTIONAL_STEP_FAILED", "functionalStep": failed_step}
                        if stateful:
                            rejection["observation"] = await rpc_progress.failure_observation(page, context, origin, document_paths)
                        return rejection
                    else:
                        return {"kind": "verified", **({"functionalSteps": len(checks)} if checks else {})}
                if failed or not visible or not content:
                    if not visible or not content:
                        fail_browser("BROWSER_DOCUMENT_INCOMPLETE")
                    await relay_lifecycle.seal()
                    mark("thumbnail_failure_" + (browser_failure_code(browser_failures) or "BROWSER_DOCUMENT_INCOMPLETE"))
                    return {"kind": "failed"}
                mark("screenshot_start")
                data = await page.screenshot(type="jpeg", quality=78, animations="disabled", timeout=5000)
                await relay_lifecycle.seal()
                if failed or not 0 < len(data) <= MAX_JPEG:
                    mark("thumbnail_failure_" + (browser_failure_code(browser_failures) or "JPEG_SIZE"))
                    return {"kind": "failed"}
                return {"kind": "jpeg", "bodyBase64": base64.b64encode(data).decode("ascii")}
            finally:
                await browser.close()
    finally:
        transport.close()


if __name__ == "__main__":
    try:
        terminal = asyncio.run(render())
        # Browser and stdin relay are closed before the single terminal frame.
        # An uncertain stream must close without a competing terminal message.
        if terminal is None:
            raise ValueError("terminal missing")
        mark("terminal_ready")
        send(terminal)
    except Exception:
        mark("renderer_failed")
        sys.exit(1)
