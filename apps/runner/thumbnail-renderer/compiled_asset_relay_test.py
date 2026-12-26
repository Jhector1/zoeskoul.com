"""Exercise production relay functions without launching Chromium or Docker.
The renderer source is imported selectively so this test needs only stdlib.
"""
import ast
import asyncio
import base64
import hashlib
import http.client
import http.server
import json
from pathlib import Path
import re
import subprocess
import threading
import time
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[3]
RENDERER = Path(__file__).with_name("render.py")
WORKER = ROOT / "apps/runner/src/services/build/tanstackPreviewHttpWorker.ts"
POLICY = ROOT / "packages/build-contracts/src/zoebuildResourcePolicy.ts"
LIMITS = json.loads(subprocess.check_output([
    "node", "--experimental-strip-types", "--input-type=module", "-e",
    f'import {{ZOEBUILD_RENDERER_LIMITS as r,ZOEBUILD_TIMING as timing}} from {json.dumps(POLICY.as_uri())};console.log(JSON.stringify({{...r,compiledAssetMs:timing.privateVerification.compiledAssetMs}}))',
], text=True))


def renderer_namespace():
    tree = ast.parse(RENDERER.read_text(), filename=str(RENDERER))
    names = {"MAX_REPLY", "MAX_COMPILED_ASSET", "COMPILED_ASSET_CHUNK"}
    nodes = [n for n in tree.body if (
        isinstance(n, ast.Assign) and any(isinstance(t, ast.Name) and t.id in names for t in n.targets)
    ) or (isinstance(n, ast.AsyncFunctionDef) and n.name in ("relay_frame", "read_relay_reply"))]
    ns = dict(json=json, base64=base64, send=lambda _: None)
    exec(compile(ast.Module(body=nodes, type_ignores=[]), str(RENDERER), "exec"), ns)
    return ns


def worker_namespace():
    # Execute the actual embedded Python function (not a reimplementation).
    text = WORKER.read_text()
    code = text[text.index("class WorkerFailure(Exception):"):text.index("# Internal-only synthetic API verification.")]
    code += text[text.index("def canonical_media_path(path):"):text.index("def perform(item):")]
    code = code.replace("${ZOEBUILD_TIMING.privateVerification.compiledAssetMs / 1000}", str(LIMITS["compiledAssetMs"] / 1000))
    ns = dict(http=http, re=re, hashlib=hashlib, time=time,
              MAX_RESPONSE=LIMITS["responseBodyBytes"], MAX_COMPILED_ASSET=LIMITS["compiledAssetBytes"],
              COMPILED_ASSET_CHUNK=LIMITS["compiledAssetChunkBytes"])
    exec(compile(code, str(WORKER), "exec"), ns)
    return ns


class RendererChunks(unittest.IsolatedAsyncioTestCase):
    async def relay(self, frames, kind="get"):
        ns = renderer_namespace()
        self.assertEqual(ns["MAX_COMPILED_ASSET"], LIMITS["compiledAssetBytes"])
        self.assertEqual(ns["COMPILED_ASSET_CHUNK"], LIMITS["compiledAssetChunkBytes"])
        reader = asyncio.StreamReader(limit=ns["MAX_REPLY"])
        for frame in frames:
            reader.feed_data((json.dumps(frame) + "\n").encode())
        reader.feed_eof()
        return await ns["read_relay_reply"](reader, {"kind": kind})

    async def test_large_exact_body(self):
        data = b"x" * (LIMITS["responseBodyBytes"] + 1)
        chunk = LIMITS["compiledAssetChunkBytes"]
        frames = [{"status": 200, "contentType": "image/png", "compiledAssetBytes": len(data)}]
        frames += [{"bodyBase64": base64.b64encode(data[i:i+chunk]).decode()} for i in range(0, len(data), chunk)]
        self.assertEqual((await self.relay(frames))["compiledBody"], data)

    async def test_rejects_truncated_oversized_and_wrong_lane(self):
        header = {"status": 200, "contentType": "image/png", "compiledAssetBytes": LIMITS["responseBodyBytes"] + 1}
        for frames, kind in [([header], "get"), ([header, {"bodyBase64": "eA=="}], "get"),
                             ([{**header, "compiledAssetBytes": LIMITS["compiledAssetBytes"] + 1}], "get"),
                             ([header], "browser-request")]:
            with self.subTest(kind=kind, count=len(frames)), self.assertRaises(ValueError):
                await self.relay(frames, kind)

    async def test_legacy_reply_unchanged(self):
        frame = {"status": 200, "contentType": "text/css", "bodyBase64": "eA=="}
        self.assertEqual(await self.relay([frame]), frame)


class ActualHttpIdentity(unittest.TestCase):
    def test_exact_digest_and_denials(self):
        payload = b"x" * (LIMITS["responseBodyBytes"] + 1)
        class Handler(http.server.BaseHTTPRequestHandler):
            def log_message(self, *_):
                pass
            def do_GET(self):
                body = payload + (b"y" if self.path == "/extra.png" else b"")
                if self.path == "/short.png":
                    body = body[:-1]
                self.send_response(302 if self.path == "/redirect.png" else 200)
                self.send_header("Content-Type", "image/png")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                try:
                    self.wfile.write(body)
                except (BrokenPipeError, ConnectionResetError):
                    pass
        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        connection = http.client.HTTPConnection
        def local_connection(host, port, **kwargs):
            self.assertEqual((host, port), ("127.0.0.1", 5173))
            return connection(host, server.server_port, **kwargs)
        ns = worker_namespace()
        request = dict(id=1, operation="verify-compiled-asset", path="/image.png", accept="*/*",
                       byteLength=len(payload), sha256=hashlib.sha256(payload).hexdigest(),
                       deadlineMs=time.time_ns() // 1000000 + 20000)
        try:
            with patch.object(http.client, "HTTPConnection", local_connection):
                receipt = ns["verify_compiled_asset"](request)
                self.assertEqual(receipt, dict(id=1, status=200, contentType="image/png", byteLength=len(payload), sha256=request["sha256"]))
                self.assertEqual(ns["verify_compiled_asset"]({**request, "path":"/media/hero%20image.png"}), receipt)
                for change in [dict(path="/media/%2e%2e/foo.jpg"), dict(path="/media/%252F.jpg"),dict(sha256="0"*64), dict(path="/extra.png"), dict(path="/short.png"),
                               dict(path="/redirect.png"), dict(path="/../image.png"), dict(path="/api/private"),
                               dict(byteLength=LIMITS["compiledAssetBytes"]+1), dict(deadlineMs=0)]:
                    with self.subTest(change=change), self.assertRaises((ns["WorkerFailure"], ValueError)):
                        ns["verify_compiled_asset"]({**request, **change})
        finally:
            server.shutdown()
            server.server_close()
            thread.join()


if __name__ == "__main__":
    unittest.main()
