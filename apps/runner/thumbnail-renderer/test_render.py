"""Trusted synthetic fixture, no real projects, secrets, Docker or network calls."""
import base64
import asyncio
from unittest.mock import patch
import io
import json
import subprocess
import sys
import unittest
from pathlib import Path
from PIL import Image
from render import relay_accept, relay_path, stylesheet_mime_ok, parse_checks, parse_handshake, relay_headers, SANDBOX, DOCUMENT_CSP

ROOT=Path(__file__).resolve().parent
BASE="/__zoebuild_dev_preview_public_base__/"

class RenderTest(unittest.TestCase):
    def test_direct_capability_handshake(self):
        from render import parse_direct_verification
        checks = [{"op":"assert-text","text":"Ready"}]
        for stateful, commerce in ((True, False), (False, True), (True, True)):
            envelope = {"kind":"verify-direct","stateful":stateful,"commerce":commerce,"checks":checks}
            self.assertEqual(parse_direct_verification(envelope), (stateful, commerce, checks))
        for envelope in ({"kind":"verify-direct","stateful":False,"commerce":False},
                         {"kind":"verify-direct","stateful":True,"commerce":True},
                         {"kind":"verify-direct","stateful":1,"commerce":True},
                         {"kind":"verify-direct","stateful":False,"commerce":True,"extra":True},
                         {"kind":"verify-stateful","checks":checks}):
            with self.assertRaises(ValueError):
                parse_direct_verification(envelope)
        self.assertEqual(parse_direct_verification({"kind":"verify-direct","stateful":False,"commerce":True}), (False, True, None))

    def test_shared_direct_csp(self):
        from render import direct_document_csp
        standard = direct_document_csp()
        commerce = direct_document_csp(commerce=True)
        self.assertEqual(commerce.replace(" https://cdn.shopify.com", ""), standard)
        self.assertIn("img-src 'self' data: blob: https://cdn.shopify.com;", commerce)
        self.assertIn("connect-src 'self'; frame-src 'none';", commerce)

    def test_shared_relay_reply(self):
        from render import read_relay_reply
        async def check():
            for payload in (b'{"status":200}\n', b'', b'{}'):
                reader = asyncio.StreamReader()
                reader.feed_data(payload)
                reader.feed_eof()
                with patch("render.send") as send:
                    if payload.endswith(b"\n"):
                        self.assertEqual(await read_relay_reply(reader, {"kind":"get"}), {"status":200})
                    else:
                        with self.assertRaises(ValueError):
                            await read_relay_reply(reader, {"kind":"get"})
                    send.assert_called_once_with({"kind":"get"})
        asyncio.run(check())

    def test_verification_budget(self):
        from render import verification_alarm_seconds
        self.assertEqual(verification_alarm_seconds(None),70)
        self.assertEqual(verification_alarm_seconds([{}]),73)
        self.assertEqual(verification_alarm_seconds([{}]*16),118)
        with self.assertRaises(ValueError): verification_alarm_seconds([{}]*17)

    def test_thumbnail_playback_policy(self):
        from render import skip_thumbnail_playback
        self.assertTrue(skip_thumbnail_playback(False, "media"))
        for resource in ("media", "document", "script", "stylesheet", "image", "font", "fetch", "xhr"):
            self.assertFalse(skip_thumbnail_playback(True, resource))
            if resource != "media":
                self.assertFalse(skip_thumbnail_playback(False, resource))

    def test_thumbnail_missing_passive_resource_policy(self):
        from render import missing_resource_blocks_capture
        for kind in ("document", "script", "stylesheet", "image", "font", "fetch", "xhr"):
            self.assertTrue(missing_resource_blocks_capture(True, kind))
            self.assertEqual(missing_resource_blocks_capture(False, kind), kind in ("document", "script", "stylesheet"))

    def capture(self, broken=False, wrong_css=False, missing_image=False):
        html=f'''<!doctype html><html><head><link rel="stylesheet" href="/style.css"></head>
        <body><h1>Fixture homepage</h1><img src="{BASE}sample.png"><img src="https://external.invalid/never">
        <video preload="auto" poster="{BASE}sample.png" src="{BASE}oversized.mp4"></video>
        <audio preload="auto" src="{BASE}oversized.m4a"></audio>
        <script type="module" src="/app.js"></script></body></html>'''.encode()
        image=io.BytesIO(); Image.new("RGB",(100,80),(10,90,200)).save(image,format="PNG")
        replies={"":("text/html",html),"style.css":("text/css",b"@import \"nested.css\"; img{width:100px}"),"nested.css":("text/css",b"body{background:#ef8060;font-size:48px}"),"module.css?import":("application/javascript",b"export default true;"),"sample.png":("image/png",image.getvalue()),"app.js":("application/javascript",b"import './module.css?import'; if(!isSecureContext || typeof crypto.randomUUID!=='function') throw Error('secure context required'); crypto.randomUUID(); if(location.pathname !== '/') throw Error('Hydration failed because the server rendered a different route'); document.querySelector('h1').textContent='Rendered homepage'" if not broken else b"throw Error('broken')")}
        if missing_image: replies.pop("sample.png")
        seen=[]; jpeg=None; failed=False
        with subprocess.Popen([sys.executable,"-u",str(ROOT/"render.py")],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,text=True) as p:
            try:
                for line in p.stdout:
                    msg=json.loads(line)
                    if msg["kind"]=="ready":
                        p.stdin.write('{"kind":"start"}\n');p.stdin.flush()
                    elif msg["kind"]=="get":
                        path=msg["path"];seen.append(path)
                        accept=msg["accept"]
                        self.assertEqual(accept,"text/css" if path in ("style.css","nested.css") else "*/*")
                        if path in replies:
                            mime,body=replies[path]
                            if wrong_css and path=="style.css":mime,body="application/javascript",b"export default true;"
                            reply={"status":200,"contentType":mime,"bodyBase64":base64.b64encode(body).decode()}
                        else:reply={"status":404}
                        p.stdin.write(json.dumps(reply)+"\n");p.stdin.flush()
                    elif msg["kind"]=="jpeg":jpeg=base64.b64decode(msg["bodyBase64"])
                    elif msg["kind"]=="failed":failed=True
                p.wait(timeout=10)
            finally:
                if p.poll() is None:p.kill()
        self.assertFalse(any("external.invalid" in p for p in seen))
        self.assertNotIn("oversized.mp4", seen)
        self.assertNotIn("oversized.m4a", seen)
        self.assertIn("",seen);self.assertIn("style.css",seen)
        if not wrong_css: self.assertIn("sample.png",seen);self.assertIn("app.js",seen)
        if not wrong_css and not broken:
            self.assertIn("nested.css",seen);self.assertIn("module.css?import",seen)
        return jpeg,failed
    def verify(self, html, replies=None, checks=None):
        replies = {"": ("text/html", html.encode()), **(replies or {})}
        terminal = []
        seen = []
        with subprocess.Popen([sys.executable, "-u", str(ROOT / "render.py")], stdin=subprocess.PIPE,
                              stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True) as p:
            try:
                for line in p.stdout:
                    msg = json.loads(line)
                    if msg["kind"] == "ready":
                        p.stdin.write(json.dumps({"kind":"verify", **({"checks":checks} if checks is not None else {})}) + "\n"); p.stdin.flush()
                    elif msg["kind"] == "get":
                        path = msg["path"]; seen.append(path)
                        if path in replies:
                            mime, body = replies[path]
                            reply = {"status": 200, "contentType": mime, "bodyBase64": base64.b64encode(body).decode()}
                        else:
                            reply = {"status": 404}
                        p.stdin.write(json.dumps(reply) + "\n"); p.stdin.flush()
                    else:
                        terminal.append(msg)
                p.wait(timeout=10)
            finally:
                if p.poll() is None: p.kill()
        self.assertIn("", seen)
        self.assertEqual(len(terminal), 1)
        return terminal[0]

    def test_stateful_browser_secure_cookie_roundtrip(self):
        rpc = "_serverFn/" + "a" * 64
        html = b'<!doctype html><html><body><button id="run">Run</button><p id="result">Waiting</p><script src="/app.js"></script></body></html>'
        script = ("document.querySelector('#run').onclick=async()=>{const a=await fetch('/"+rpc+"',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({data:{}})});if(!a.ok)throw Error('post');const b=await fetch('/"+rpc+"');document.querySelector('#result').textContent=b.ok?'Session confirmed':'Session missing';};").encode()
        plan = [{"op":"click","role":"button","name":"Run"},{"op":"assert-text","text":"Session confirmed"}]
        terminal, calls = [], []
        with subprocess.Popen([sys.executable,"-u",str(ROOT / "render.py")],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,text=True) as p:
            try:
                for line in p.stdout:
                    message = json.loads(line)
                    if message["kind"] == "ready":
                        reply = {"kind":"verify-direct","stateful":True,"commerce":False,"checks":plan}
                    elif message["kind"] == "get":
                        self.assertEqual(message["path"], "app.js")
                        reply = {"status":200,"contentType":"text/javascript","bodyBase64":base64.b64encode(script).decode()}
                    elif message["kind"] == "browser-request":
                        calls.append((message["method"], message["path"], message["cookie"]))
                        if message["path"] == "":
                            reply = {"status":200,"headers":{"content-type":"text/html"},"bodyBase64":base64.b64encode(html).decode(),"setCookies":[]}
                        elif message["path"] == rpc and message["method"] == "POST":
                            reply = {"status":200,"headers":{"content-type":"application/json"},"bodyBase64":"e30=","setCookies":["fixture=synthetic; Path=/; Secure; HttpOnly; SameSite=Lax"]}
                        elif message["path"] == rpc:
                            reply = {"status":200 if "fixture=synthetic" in message["cookie"] else 401,"headers":{"content-type":"application/json"},"bodyBase64":"e30=","setCookies":[]}
                        else:
                            self.fail("Unexpected relay request")
                    else:
                        terminal.append(message)
                        continue
                    p.stdin.write(json.dumps(reply)+"\n");p.stdin.flush()
                p.wait(timeout=10)
            finally:
                if p.poll() is None: p.kill()
        self.assertIn(("POST",rpc,""),calls)
        self.assertIn(("GET",rpc,"fixture=synthetic"),calls)
        self.assertEqual(terminal,[{"kind":"verified","functionalSteps":2}])

    def test_stateful_navigation_waits_for_delayed_registration(self):
        import time
        rpc = "_serverFn/" + "b" * 64
        html = b'<!doctype html><html><body><button id="run">Create account</button><script src="/app.js"></script></body></html>'
        script = ("document.querySelector('#run').onclick=async()=>{await fetch('/"+rpc+"',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({data:{}})});};").encode()
        plan = [{"op":"click","role":"button","name":"Create account"},{"op":"navigate","path":"/purchasing"},{"op":"assert-text","text":"Purchasing authenticated"}]
        terminal, calls = [], []
        with subprocess.Popen([sys.executable,"-u",str(ROOT / "render.py")],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,text=True) as p:
            try:
                for line in p.stdout:
                    message = json.loads(line)
                    if message["kind"] == "ready":
                        reply = {"kind":"verify-direct","stateful":True,"commerce":False,"checks":plan}
                    elif message["kind"] == "get":
                        self.assertEqual(message["path"], "app.js")
                        reply = {"status":200,"contentType":"text/javascript","bodyBase64":base64.b64encode(script).decode()}
                    elif message["kind"] == "browser-request":
                        calls.append((message["method"], message["path"], bool(message["cookie"])))
                        if message["path"] == "":
                            body = html
                            reply = {"status":200,"headers":{"content-type":"text/html"},"bodyBase64":base64.b64encode(body).decode(),"setCookies":[]}
                        elif message["path"] == rpc and message["method"] == "POST":
                            time.sleep(0.75)
                            reply = {"status":200,"headers":{"content-type":"application/json"},"bodyBase64":"e30=","setCookies":["fixture=synthetic; Path=/; Secure; HttpOnly; SameSite=Lax"]}
                        elif message["path"] == "purchasing":
                            body = b"<html><body><h1>Purchasing authenticated</h1></body></html>" if "fixture=synthetic" in message["cookie"] else b"<html><body><h1>Sign in</h1></body></html>"
                            reply = {"status":200,"headers":{"content-type":"text/html"},"bodyBase64":base64.b64encode(body).decode(),"setCookies":[]}
                        else:
                            self.fail("Unexpected relay request")
                    else:
                        terminal.append(message)
                        continue
                    p.stdin.write(json.dumps(reply)+"\n"); p.stdin.flush()
                p.wait(timeout=10)
            finally:
                if p.poll() is None:p.kill()
        self.assertEqual([c for c in calls if c[0]=="POST"], [("POST",rpc,False)])
        self.assertIn(("GET","purchasing",True),calls)
        self.assertEqual(terminal,[{"kind":"verified","functionalSteps":3}])

    def test_functional_plan_validation_and_policy(self):
        plan=[{"op":"navigate","path":"/checkout"},{"op":"assert-text","text":"Ready"}]
        self.assertEqual(parse_checks(plan),plan)
        self.assertEqual(parse_handshake((json.dumps({"kind":"verify","checks":plan})+"\n").encode()),(True,plan))
        for path in ("https://outside.invalid/","/api/private","/_serverFn/test","/../foo","/foo\n","//outside.invalid","/foo?q=x"):
            with self.assertRaises(ValueError): parse_checks([{"op":"navigate","path":path},plan[1]])
        with self.assertRaises(ValueError): parse_checks([{"op":"evaluate","script":"alert(1)"},plan[1]])
        with self.assertRaises(ValueError): parse_checks([plan[0]])
        with self.assertRaises(ValueError): parse_checks([plan[1]]*17)
        self.assertEqual(relay_path("http://preview.invalid/checkout","GET",True,True,{"/checkout"}),"checkout")
        self.assertIsNone(relay_path("http://preview.invalid/checkout","POST",True,True,{"/checkout"}))
        self.assertIsNone(relay_path("http://preview.invalid/unknown","GET",True,True,{"/checkout"}))
        headers=relay_headers("text/html",True)
        self.assertIn("sandbox allow-scripts allow-forms;",headers["Content-Security-Policy"])
        self.assertIn("form-action 'none'",headers["Content-Security-Policy"])
        self.assertNotIn("allow-same-origin",headers["Content-Security-Policy"])
        self.assertEqual(relay_headers("application/javascript",True)["Access-Control-Allow-Origin"],"*")

    def test_functional_form_opaque_origin_and_route(self):
        html='''<html><body><a href="/checkout">Checkout</a><h1>Start</h1></body></html>'''
        checkout='''<html><body><form><label>Name <input required name="name"></label><button>Place sample order</button></form><p id="result">Not submitted</p><script type="module" src="/assets/app.js"></script></body></html>'''
        js=b"""let opaque=false;try{window.parent.document.body}catch{opaque=true}if(!opaque)throw Error('parent visible');document.querySelector('form').addEventListener('submit',e=>{e.preventDefault();document.querySelector('#result').textContent='Sample order placed'})"""
        plan=[{"op":"click","role":"link","name":"Checkout"},{"op":"assert-route","path":"/checkout"},{"op":"click","role":"button","name":"Place sample order"},{"op":"assert-text","text":"Not submitted"},{"op":"fill","label":"Name","value":"Test Customer"},{"op":"click","role":"button","name":"Place sample order"},{"op":"assert-text","text":"Sample order placed"}]
        replies={"checkout":("text/html",checkout.encode()),"assets/app.js":("application/javascript",js)}
        self.assertEqual(self.verify(html,replies,plan),{"kind":"verified","functionalSteps":len(plan)})
        failed=[*plan[:-1],{"op":"assert-text","text":"Unexpected result"}]
        self.assertEqual(self.verify(html,replies,failed),{"kind":"verification-rejected","code":"BROWSER_FUNCTIONAL_STEP_FAILED","functionalStep":len(failed)-1})

    def test_accessible_name_is_not_visible_text_and_role_assertion_is_exact(self):
        html = '<html><body><h1>Store</h1><a href="/bag" aria-label="Shopping bag, 1 items">BAG 1</a></body></html>'
        step = {"op":"assert-role","role":"link","name":"Shopping bag, 1 items"}
        self.assertEqual(parse_checks([step]), [step])
        self.assertEqual(self.verify(html, checks=[step]), {"kind":"verified","functionalSteps":1})
        for wrong in ({"op":"assert-text","text":step["name"]}, {**step,"name":"Shopping bag, 2 items"}, {**step,"role":"button"}):
            self.assertEqual(self.verify(html, checks=[wrong]), {"kind":"verification-rejected","code":"BROWSER_FUNCTIONAL_STEP_FAILED","functionalStep":0})
        with self.assertRaises(ValueError): parse_checks([{**step,"selector":"#bag"}])

    def test_existence_assertions_accept_multiple_exact_visible_matches(self):
        html = '<html><body><h1>Fixture</h1><a hidden href="/bag">Bag 1</a><a href="/bag">Bag 1</a><p><a href="/bag">Bag 1</a></p></body></html>'
        checks = [{"op":"assert-text","text":"Bag 1"},{"op":"assert-role","role":"link","name":"Bag 1"}]
        self.assertEqual(self.verify(html, checks=checks), {"kind":"verified","functionalSteps":2})
        for step in ({"op":"assert-text","text":"Bag 2"},{"op":"assert-role","role":"link","name":"Bag 2"},{"op":"click","role":"link","name":"Bag 1"}):
            self.assertEqual(self.verify(html, checks=[*checks,step]), {"kind":"verification-rejected","code":"BROWSER_FUNCTIONAL_STEP_FAILED","functionalStep":2})
        hidden = '<html><body><h1>Fixture</h1><a hidden href="/bag">Bag 1</a></body></html>'
        for step in checks:
            self.assertEqual(self.verify(hidden, checks=[step]), {"kind":"verification-rejected","code":"BROWSER_FUNCTIONAL_STEP_FAILED","functionalStep":0})

    def test_native_network_submission_stays_blocked(self):
        html='<html><body><form method="POST" action="/checkout"><button>Send native</button></form><p>Still here</p></body></html>'
        plan=[{"op":"click","role":"button","name":"Send native"},{"op":"assert-route","path":"/"},{"op":"assert-text","text":"Still here"}]
        self.assertEqual(self.verify(html,checks=plan),{"kind":"verified","functionalSteps":len(plan)})

    def test_candidate_root_route_policy(self):
        origin = "http://preview.invalid"
        self.assertEqual(relay_path(origin + "/", "GET", True, True), "")
        self.assertEqual(relay_path(origin + "/media/hero%20photo.jpg?q=", "GET", False, True), "media/hero%20photo.jpg?q=")
        self.assertIsNone(relay_path(origin + "//media/photo.jpg", "GET", False, True))
        self.assertIsNone(relay_path(origin + "/media/photo.jpg?q=", "GET", True, True))
        self.assertEqual(relay_path(origin + "/assets/app.js", "GET", False, True), "assets/app.js")
        self.assertIsNone(relay_path(origin + BASE, "GET", True, True))
        self.assertIsNone(relay_path(origin + "/", "POST", True, True))
        self.assertIsNone(relay_path("https://external.invalid/", "GET", False, True))
        self.assertIsNone(relay_path(origin + BASE, "GET", True))
        secure = "https://preview.invalid"
        self.assertEqual(relay_path(secure + "/", "GET", True), "")
        self.assertIsNone(relay_path(secure + BASE, "GET", True))
        self.assertIsNone(relay_path(secure + "/?q=1", "GET", True))
        self.assertIsNone(relay_path(secure + "//asset.js", "GET", False))
        self.assertEqual(relay_path(secure + "/assets/app.js", "GET", False), "assets/app.js")
        self.assertEqual(relay_path(secure + BASE + "@vite/client", "GET", False), "@vite/client")
        self.assertIsNone(relay_path(secure + BASE, "POST", True))
        self.assertIsNone(relay_path(secure + BASE + "other", "GET", True))
        self.assertIsNone(relay_path("https://external.invalid" + BASE, "GET", True))
        self.assertIsNone(relay_path(secure + "/", "GET", True, True))

    def test_closed_policy_categories(self):
        from render import blocked_request_code, browser_failure_code
        origin = "http://preview.invalid"
        for url, method, navigation, expected in (
            (origin + "/private?secret=fixture", "GET", True, "BROWSER_POLICY_NAVIGATION"),
            (origin + "/private", "POST", False, "BROWSER_POLICY_METHOD"),
            (origin + "/private", "GET", False, "BROWSER_POLICY_REQUEST_SHAPE"),
            ("https://external.invalid/private", "GET", True, "BROWSER_EXTERNAL_RESOURCE_BLOCKED"),
        ):
            self.assertEqual(blocked_request_code(url, method, navigation), expected)
        self.assertEqual(browser_failure_code({"BROWSER_POLICY_NAVIGATION","BROWSER_NAVIGATION_UNVERIFIED"}), "BROWSER_POLICY_NAVIGATION")
        self.assertEqual(browser_failure_code({"BROWSER_POLICY_NAVIGATION","BROWSER_RELAY_FAILURE"}), "BROWSER_RELAY_FAILURE")
        self.assertIsNone(browser_failure_code({"untrusted private value"}))

    def test_thumbnail_exception_categories(self):
        from render import thumbnail_exception_category
        for message, expected in (
            ("crypto.randomUUID is not a function PRIVATE", "secure-context-api"),
            ("Failed to fetch dynamically imported module PRIVATE", "module-load"),
            ("Hydration failed because the server rendered PRIVATE", "hydration"),
            ("WebSocket PRIVATE", "websocket"),
            ("PRIVATE is not defined", "reference"),
            ("Cannot read properties of undefined PRIVATE", "type"),
            ("PRIVATE arbitrary error", "other"),
        ):
            self.assertEqual(thumbnail_exception_category(message), expected)

    def test_candidate_verified(self):
        self.assertEqual(self.verify("<html><body><h1>Ready</h1></body></html>"), {"kind": "verified"})

    def test_candidate_page_exception_is_bounded(self):
        html = "<html><body><h1>Ready</h1><script>throw Error('PRIVATE_FIXTURE_ERROR')</script></body></html>"
        self.assertEqual(self.verify(html), {"kind": "verification-rejected", "code": "BROWSER_PAGE_EXCEPTION"})

    def test_candidate_hydration_diagnostics_are_bounded(self):
        for script in (
            "console.error('A tree hydrated but some attributes of the server rendered HTML did not match PRIVATE_FIXTURE')",
            "console.warn('Hydration failed because the server rendered text did not match PRIVATE_FIXTURE')",
            "console.error('Minified React error #418; PRIVATE_FIXTURE')",
            "throw Error('Minified React error #418; PRIVATE_FIXTURE')",
        ):
            html = '<html><body><h1>Ready</h1><script>' + script + '</script></body></html>'
            self.assertEqual(self.verify(html), {"kind":"verification-rejected", "code":"BROWSER_HYDRATION_MISMATCH"})
        html = '<html><body><h1>Ready</h1><script>console.warn("Unrelated warning"); console.error("Application log")</script></body></html>'
        self.assertEqual(self.verify(html), {"kind":"verified"})

    def test_candidate_missing_resource_is_not_code_diagnosis(self):
        html = '<html><body><h1>Ready</h1><script src="/missing.js"></script><script>throw Error("fixture")</script></body></html>'
        self.assertEqual(self.verify(html), {"kind": "verification-rejected", "code": "BROWSER_RESOURCE_UNAVAILABLE"})

    def test_candidate_blank_is_inconclusive(self):
        self.assertEqual(self.verify("<html><body></body></html>"), {"kind": "verification-rejected", "code": "BROWSER_DOCUMENT_INCOMPLETE"})

    def test_candidate_external_asset_is_blocked_without_url_disclosure(self):
        html = '<html><body><h1>Ready</h1><img src="https://external.invalid/private-path?secret=fixture"></body></html>'
        self.assertEqual(self.verify(html), {"kind": "verification-rejected", "code": "BROWSER_EXTERNAL_RESOURCE_BLOCKED"})

    def test_candidate_bad_stylesheet_is_bounded(self):
        html = '<html><head><link rel="stylesheet" href="/style.css"></head><body><h1>Ready</h1></body></html>'
        self.assertEqual(self.verify(html, {"style.css": ("application/javascript", b"export default 1;")}),
                         {"kind": "verification-rejected", "code": "BROWSER_RESOURCE_CONTENT_TYPE"})

    def test_actual_render(self):
        jpeg,failed=self.capture();self.assertFalse(failed);self.assertIsNotNone(jpeg)
        image=Image.open(io.BytesIO(jpeg));self.assertEqual(image.size,(1280,720))
        r,g,b=image.getpixel((1000,600));self.assertGreater(r,210);self.assertLess(g,150);self.assertLess(b,120)
        self.assertLess(len(jpeg),512*1024)
    def test_accept_and_mime_contract(self):
        self.assertEqual(relay_accept("stylesheet"),"text/css")
        for kind in ("script","document","image","font"):
            self.assertEqual(relay_accept(kind),"*/*")
        self.assertTrue(stylesheet_mime_ok("stylesheet","text/css; charset=utf-8"))
        self.assertFalse(stylesheet_mime_ok("stylesheet","application/javascript"))
        self.assertFalse(stylesheet_mime_ok("stylesheet",None))
        self.assertTrue(stylesheet_mime_ok("script","application/javascript"))
    def test_missing_passive_image_still_captures(self):
        jpeg,failed=self.capture(missing_image=True);self.assertFalse(failed);self.assertIsNotNone(jpeg)
    def test_wrong_stylesheet_mime_not_cached(self):
        jpeg,failed=self.capture(wrong_css=True);self.assertTrue(failed);self.assertIsNone(jpeg)
    def test_script_failure_not_cached(self):
        jpeg,failed=self.capture(broken=True);self.assertTrue(failed);self.assertIsNone(jpeg)



class StatefulRpcProgressTest(unittest.IsolatedAsyncioTestCase):
    async def test_dependent_navigation_waits_and_mutation_is_not_replayed(self):
        from render import StatefulRpcProgress, execute_stateful_check
        progress = StatefulRpcProgress()
        actions = []
        progress.begin()
        async def complete():
            await asyncio.sleep(0.15)
            progress.response("POST", 200)
            progress.end()
        async def action(frame, step, origin):
            self.assertEqual(progress.pending, 0)
            actions.append(step["op"])
        task = asyncio.create_task(complete())
        with patch("render.execute_check", action):
            await execute_stateful_check(None, {"op":"navigate"}, "https://preview.invalid", progress)
            await execute_stateful_check(None, {"op":"click"}, "https://preview.invalid", progress)
        await task
        self.assertEqual(actions, ["navigate", "click"])
        self.assertEqual(progress.post_success, 1)

    async def test_failure_observation_has_no_cookie_values_or_unplanned_route(self):
        from render import StatefulRpcProgress
        from types import SimpleNamespace
        progress = StatefulRpcProgress()
        progress.response("POST", 401)
        class Context:
            async def cookies(self, origin):
                return [{"name":"session", "value":"private"}]
        result = await progress.failure_observation(SimpleNamespace(url="https://preview.invalid/private?secret=1"), Context(), "https://preview.invalid", {"/"})
        self.assertEqual(result, {"route":None,"cookieCount":1,"pendingRpc":0,"rpcResponses":1,"postSuccess":0,"postFailure":1,"lastRpcStatus":401})

class InteractiveDebugProtocolTest(unittest.IsolatedAsyncioTestCase):
    def test_commands_are_closed_and_route_scoped(self):
        from render import parse_debug_command
        def parse(command):
            return parse_debug_command({"kind":"debug-command", "sequence":0, "command":command}, {"/", "/purchasing"})
        for command in [{"op":"navigate","path":"/purchasing"}, {"op":"snapshot"}, {"op":"resize","width":390,"height":844}, {"op":"wait","ms":100}]:
            self.assertEqual(parse(command), command)
        for command in [{"op":"navigate","path":"/other"}, {"op":"navigate","path":"https://external.invalid"}, {"op":"evaluate","script":"1"}, {"op":"resize","width":0,"height":844}, {"op":"press","key":"Control+L"}, {"op":"wait","ms":2001}]:
            with self.assertRaises(ValueError): parse(command)

    async def test_observe_act_loop_retains_context_and_never_replays_mutation(self):
        from render import debug_session, StatefulRpcProgress, RelayLifecycle
        from types import SimpleNamespace
        progress = StatefulRpcProgress()
        page, context = object(), object()
        reader = asyncio.StreamReader()
        commands = [{"op":"click","role":"button","name":"Create account"}, {"op":"navigate","path":"/purchasing"}, {"op":"screenshot"}, {"op":"close"}]
        for i, command in enumerate(commands):
            reader.feed_data((json.dumps({"kind":"debug-command","sequence":i,"command":command})+"\n").encode())
        messages, actions = [], []
        async def observe(p, c, *_args, screenshot=False):
            self.assertIs(p, page); self.assertIs(c, context)
            return {"state":{},"text":"synthetic","jpeg":"fixture" if screenshot else None,"viewport":{"width":1280,"height":720}}
        async def act(p, command, _origin, state):
            self.assertIs(p,page); self.assertIs(state,progress)
            actions.append(command["op"])
            if command["op"] == "click": raise ValueError("simulated action failure")
        with patch("render.debug_observe",observe), patch("render.execute_stateful_check",act), patch("render.send",messages.append):
            terminal = await debug_session(page,context,progress,"https://preview.invalid",{"/","/purchasing"},asyncio.Lock(),reader,set(),RelayLifecycle())
            messages.append(terminal)
        self.assertEqual(actions,["click","navigate"])
        self.assertEqual([m["sequence"] for m in messages],[0,1,2,3,3])
        self.assertEqual(messages[1]["outcome"],"action-failed")
        self.assertEqual(messages[3]["jpeg"],"fixture")
        self.assertEqual(messages[-1],{"kind":"debug-closed","sequence":3})
        self.assertNotIn("verified",[m["kind"] for m in messages])

    async def test_observe_loop_rejects_stale_command(self):
        from render import debug_session, StatefulRpcProgress, RelayLifecycle
        reader = asyncio.StreamReader()
        reader.feed_data(b'{"kind":"debug-command","sequence":1,"command":{"op":"close"}}\n')
        async def observe(*args,**kwargs): return {}
        with patch("render.debug_observe",observe),patch("render.send"):
            with self.assertRaises(ValueError):
                await debug_session(None,None,StatefulRpcProgress(),"https://preview.invalid",{"/"},asyncio.Lock(),reader,set(),RelayLifecycle())


class InteractiveDebugChromiumTest(unittest.TestCase):
    def test_actual_chromium_context_persists_through_model_directed_actions(self):
        # Trusted synthetic fixture only. Use the same stateful relay as the
        # production verifier; no network, Docker socket, or real account.
        rpc = "_serverFn/" + "c" * 64
        html = b'<html><body><button id="run">Create account</button><script src="/app.js"></script></body></html>'
        script = ("document.querySelector('#run').onclick=async()=>{await fetch('/"+rpc+"',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({data:{}})});};").encode()
        checks = [{"op":"navigate","path":"/purchasing"},{"op":"assert-text","text":"Purchasing authenticated"}]
        commands = [{"op":"click","role":"button","name":"Create account"},{"op":"navigate","path":"/purchasing"},{"op":"resize","width":390,"height":844},{"op":"screenshot"},{"op":"close"}]
        observations, terminal, posts = [], [], []
        with subprocess.Popen([sys.executable,"-u",str(ROOT/"render.py")],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,text=True) as p:
            try:
                for line in p.stdout:
                    msg=json.loads(line)
                    if msg["kind"]=="ready": reply={"kind":"debug-stateful","checks":checks}
                    elif msg["kind"]=="get":
                        self.assertEqual(msg["path"],"app.js")
                        reply={"status":200,"contentType":"text/javascript","bodyBase64":base64.b64encode(script).decode()}
                    elif msg["kind"]=="browser-request":
                        if msg["path"]=="": body,mime,cookies=html,"text/html",[]
                        elif msg["path"]==rpc and msg["method"]=="POST":
                            posts.append(msg["method"]);body,mime,cookies=b'{}',"application/json",["fixture=synthetic; Path=/; Secure; HttpOnly; SameSite=Lax"]
                        elif msg["path"]=="purchasing":
                            self.assertIn("fixture=synthetic",msg["cookie"]);body,mime,cookies=b'<html><body><h1>Purchasing authenticated</h1></body></html>',"text/html",[]
                        else: self.fail("Unexpected relay")
                        reply={"status":200,"headers":{"content-type":mime},"bodyBase64":base64.b64encode(body).decode(),"setCookies":cookies}
                    elif msg["kind"]=="debug-observation":
                        self.assertEqual(msg["sequence"],len(observations));observations.append(msg)
                        reply={"kind":"debug-command","sequence":msg["sequence"],"command":commands[msg["sequence"]]}
                    else: terminal.append(msg);continue
                    p.stdin.write(json.dumps(reply)+"\n");p.stdin.flush()
                p.wait(timeout=10)
            finally:
                if p.poll() is None: p.kill()
        self.assertEqual(posts,["POST"])
        self.assertEqual(len(observations),5)
        self.assertIn("Purchasing authenticated",observations[2]["text"])
        self.assertEqual(observations[2]["state"]["cookieCount"],1)
        self.assertEqual(observations[4]["viewport"],{"width":390,"height":844})
        with Image.open(io.BytesIO(base64.b64decode(observations[4]["jpeg"]))) as image:
            self.assertEqual(image.size,(390,844))
        self.assertEqual(terminal,[{"kind":"debug-closed","sequence":4}])

if __name__=="__main__":unittest.main()


class BrowserProgressMarkerTest(unittest.TestCase):
    def test_source_free_marker_and_invalid_input(self):
        from contextlib import redirect_stderr
        from render import mark_browser_step
        output = io.StringIO()
        with redirect_stderr(output):
            mark_browser_step(0, "running")
            mark_browser_step(0, "completed")
            mark_browser_step(1, "failed")
            for index, state in ((-1, "running"), (16, "running"), (True, "running"), (0, "password")):
                with self.assertRaises(ValueError):
                    mark_browser_step(index, state)
        self.assertEqual(output.getvalue(), "ZOE_BROWSER_STEP=0:running\nZOE_BROWSER_STEP=0:completed\nZOE_BROWSER_STEP=1:failed\n")

class CandidateCommerceRenderTest(unittest.TestCase):
    def test_authorized_read_and_exact_image_relay(self):
        self.run_commerce_relay(False)

    def test_combined_database_and_commerce_relay(self):
        self.run_commerce_relay(True)

    def run_commerce_relay(self, stateful):
        url="https://cdn.shopify.com/s/files/1/fixture.png?v=1"
        html=b'<!doctype html><html><body><p id="result">Loading</p><script src="/app.js"></script></body></html>'
        script=b'''(async()=>{const r=await fetch('/.well-known/zoebuild/commerce',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({method:'products.list',input:{}})});const x=await r.json();const image=new Image();image.onload=()=>document.querySelector('#result').textContent=x.result[0].title;image.src=x.result[0].imageUrl;document.body.append(image);})();'''
        rpc_path="_serverFn/"+"a"*64
        if stateful:
            script=script.replace(b'(async()=>{', b'(async()=>{const db=await fetch("/'+rpc_path.encode()+b'",{method:"POST",headers:{"Content-Type":"application/json"},body:"{}"});if(!db.ok)throw Error("DB relay failed");document.body.dataset.database="passed";')
            script=script.replace(b'textContent=x.result[0].title',b'textContent=x.result[0].title+" + DB "+document.body.dataset.database')
        image=io.BytesIO();Image.new("RGB",(12,12),(1,2,3)).save(image,format="PNG")
        replies={"":("text/html",html),"app.js":("text/javascript",script)}
        terminal=[];seen=[]
        with subprocess.Popen([sys.executable,"-u",str(ROOT / "render.py")],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,text=True) as p:
            try:
                for line in p.stdout:
                    msg=json.loads(line);kind=msg["kind"]
                    if kind=="ready":reply={"kind":"verify-direct","stateful":stateful,"commerce":True,"checks":[{"op":"assert-text","text":"Real fixture product"+(" + DB passed" if stateful else "")}]}
                    elif kind=="browser-request":
                        self.assertTrue(stateful)
                        if msg["path"]=="":
                            self.assertEqual(msg["method"],"GET")
                            mime,data=replies[""]
                        else:
                            self.assertEqual(msg["path"],rpc_path);self.assertEqual(msg["method"],"POST")
                            self.assertEqual(base64.b64decode(msg["bodyBase64"]),b"{}")
                            seen.append("database-post");mime,data="application/json",b"{}"
                        reply={"status":200,"headers":{"content-type":mime},"bodyBase64":base64.b64encode(data).decode(),"setCookies":[]}
                    elif kind=="get":
                        # Chromium may ask for favicon; no arbitrary API relay.
                        if msg["path"] not in replies:reply={"status":404}
                        else:
                            mime,data=replies[msg["path"]];reply={"status":200,"contentType":mime,"bodyBase64":base64.b64encode(data).decode()}
                    elif kind=="commerce-read":
                        self.assertEqual(set(msg),{"kind","bodyBase64"})
                        self.assertEqual(json.loads(base64.b64decode(msg["bodyBase64"])),{"method":"products.list","input":{}})
                        seen.append(kind);reply={"status":200,"contentType":"application/json","bodyBase64":base64.b64encode(json.dumps({"ok":True,"result":[{"title":"Real fixture product","imageUrl":url}]}).encode()).decode()}
                    elif kind=="commerce-image":
                        self.assertEqual(msg,{"kind":"commerce-image","url":url});seen.append(kind)
                        reply={"status":200,"contentType":"image/png","bodyBase64":base64.b64encode(image.getvalue()).decode()}
                    else:terminal.append(msg);continue
                    p.stdin.write(json.dumps(reply)+"\n");p.stdin.flush()
                p.wait(timeout=10)
            finally:
                if p.poll() is None:p.kill()
        self.assertEqual(seen,(["database-post"] if stateful else [])+["commerce-read","commerce-image"])
        self.assertEqual(terminal,[{"kind":"verified","functionalSteps":1}])


class RelayLifecycleTest(unittest.IsolatedAsyncioTestCase):
    async def test_delayed_get_and_queued_request_drain_before_terminal(self):
        from render import RelayLifecycle
        lifecycle = RelayLifecycle()
        started = asyncio.Event()
        release = asyncio.Event()
        frames = []
        reader = asyncio.StreamReader()
        lock = asyncio.Lock()
        class Route:
            async def abort(self): frames.append("abort")
        async def handler(route):
            async with lock:
                await lifecycle.exchange(reader, {"kind":"get"})
                frames.append("reply")
        async def exchange(reader, frame):
            frames.append("get")
            started.set()
            await release.wait()
            return {"status":200}
        with patch("render.read_relay_reply",exchange):
            first=asyncio.create_task(lifecycle.route(Route(),handler))
            await started.wait()
            second=asyncio.create_task(lifecycle.route(Route(),handler))
            drain=asyncio.create_task(lifecycle.seal())
            await asyncio.sleep(.15)
            self.assertFalse(drain.done())
            self.assertEqual(frames,["get"])
            release.set()
            await asyncio.gather(first,second,drain)
            self.assertEqual(frames,["get","reply","get","reply"])
            self.assertTrue(lifecycle.sealed)
            self.assertEqual(lifecycle.pending,0)
            await lifecycle.route(Route(),handler)
            self.assertEqual(frames[-1],"abort")
            with self.assertRaises(ValueError):
                await lifecycle.exchange(reader,{"kind":"get"})

    async def test_unanswered_relay_never_seals_successfully(self):
        from render import RelayLifecycle
        lifecycle=RelayLifecycle()
        reader=asyncio.StreamReader()
        started=asyncio.Event()
        async def unanswered(reader,frame):
            started.set()
            await asyncio.Event().wait()
        with patch("render.read_relay_reply",unanswered):
            task=asyncio.create_task(lifecycle.exchange(reader,{"kind":"get"}))
            await started.wait()
            task.cancel()
            with self.assertRaises(asyncio.CancelledError): await task
        self.assertTrue(lifecycle.poisoned)
        with self.assertRaises(ValueError): await lifecycle.seal()
        self.assertFalse(lifecycle.sealed)

    async def test_pending_drain_timeout_is_fail_closed(self):
        from render import RelayLifecycle
        lifecycle=RelayLifecycle();lifecycle.begin()
        with patch("render.STATEFUL_ASSERTION_LIMIT_SECONDS",.02):
            with self.assertRaises(asyncio.TimeoutError): await lifecycle.seal()
        self.assertFalse(lifecycle.sealed)
        lifecycle.end()
