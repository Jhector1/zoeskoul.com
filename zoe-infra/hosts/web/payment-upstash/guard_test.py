"""Render the actual production overlays offline with an isolated Compose process."""
import copy
import hashlib
import json
import os
from pathlib import Path
import secrets
import subprocess
import tempfile
import unittest

import guard as g


class Contract(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        path = Path(tmp.name).resolve()
        runtime, secret = path/"runtime", path/"redis"
        runtime.write_text("PAYMENT_DATABASE=zoeskoul\nPAYMENT_PLATFORM_GENERATION=4\nPAYMENT_MERCHANT_GENERATION=7\n")
        origin = "https://lab-22d.upstash.io"
        secret.write_text(g.URL+"="+origin+"\n"+g.TOKEN+"="+secrets.token_hex()+"==\n")
        secret.chmod(0o600)
        repo = "ghcr.io/jhector1/zoeskoul-payment"
        env = self.env = dict(PATH=os.environ["PATH"], HOME=str(path), COMPOSE_DISABLE_ENV_FILE="1",
            PAYMENT_RUNTIME_FILE=str(runtime), PAYMENT_UPSTASH_FILE=str(secret),
            PAYMENT_UPSTASH_HOST="lab-22d.upstash.io", PAYMENT_UPSTASH_RELAY_IP="172.29.2.6",
            PAYMENT_UPSTASH_SUBNET="172.29.2.0/29", PAYMENT_UPSTASH_ORIGIN_SHA256=hashlib.sha256(origin.encode()).hexdigest(),
            PAYMENT_NETWORK="zoeskoul-payment-private", PAYMENT_DATABASE_NETWORK="zoeskoul_db_private",
            PAYMENT_HANDOFF_NETWORK="zoeskoul-build-handoff-private", PAYMENT_STRIPE_RELAY_IP="192.168.64.254",
            PAYMENT_ENVIRONMENT="live", PAYMENT_PUBLIC_ORIGIN="https://payments.zoeskoul.com",
            PAYMENT_COMBINED_CA_FILE=str(path/"ca"), PAYMENT_PRIVATE_EDGE_IMAGE="caddy@sha256:"+"d"*64,
            PAYMENT_PRIVATE_EDGE_CADDYFILE=str(path/"Caddyfile"), PAYMENT_PRIVATE_EDGE_DATA_DIR=str(path/"data"),
            PAYMENT_PRIVATE_EDGE_CONFIG_DIR=str(path/"config"), PAYMENT_REPOSITORY=repo, PAYMENT_DIGEST="a"*64,
            V22D_PREVIOUS=repo+"@sha256:"+"a"*64, PAYMENT_UPSTASH_IMAGE=repo+"@sha256:"+"b"*64)
        self.secret = g.credentials(secret, env)
        base = Path(g.OVERLAY).parent.parent
        cli = [os.environ["COMPOSE_BIN"]] if os.getenv("COMPOSE_BIN") else ["docker","compose"]
        def render(*extra):
            return json.loads(subprocess.check_output([*cli,"-p","fixture","--profile","payment",
                "-f",base/"docker-compose.payment.yml","-f",base/"docker-compose.payment.production.yml",
                *extra,"config","--format","json"],env=env,cwd=path))
        self.old, self.new = render(), render("-f",g.OVERLAY)
        g.validate(self.old, self.new, env, self.secret)

    def test_runtime_drift(self):
        for service, field, value in [
            ("payment","networks",{"payment_upstash_outbound":{}}),
            ("payment","extra_hosts",["api.stripe.com:192.168.64.254"]),
            ("payment","image","latest"), ("payment","ports",[443]),
            (g.RELAY,"networks",{"database_private":{}}), (g.RELAY,"volumes",["/etc:/host"]),
            (g.RELAY,"command",["sleep","infinity"]), (g.RELAY,"privileged",True),
        ]:
            with self.subTest(service=service,field=field), self.assertRaises(SystemExit):
                n = copy.deepcopy(self.new)
                n["services"][service][field] = value
                g.validate(self.old,n,self.env,self.secret)
        for service, key in [("payment","PAYMENT_PLATFORM_GENERATION"),("payment",g.PIN),("payment",g.URL),
                             ("payment",g.TOKEN),(g.RELAY,g.TOKEN),(g.RELAY,"DATABASE_URL")]:
            with self.subTest(service=service,key=key), self.assertRaises(SystemExit):
                n = copy.deepcopy(self.new)
                n["services"][service]["environment"][key] = "changed"
                g.validate(self.old,n,self.env,self.secret)

    def test_protected_binding(self):
        p = Path(self.env["PAYMENT_UPSTASH_FILE"])
        link = p.with_name("link")
        link.symlink_to(p)
        with self.assertRaises(SystemExit):
            g.credentials(link,self.env)
        with self.assertRaises(SystemExit):
            g.credentials(p,{**self.env,g.PIN:"b"*64})
        p.chmod(0o644)
        with self.assertRaises(SystemExit):
            g.credentials(p,self.env)
        p.chmod(0o600)
        p.write_text(p.read_text()+"EXTRA=1\n")
        with self.assertRaises(SystemExit):
            g.credentials(p,self.env)

    def test_inspect(self):
        s = self.new["services"][g.RELAY]
        image = dict(Id="sha256:"+"f"*64,Config=dict(Env=["NODE_ENV=production"]))
        cfg = dict(Labels={"com.docker.compose.project":"fixture","com.docker.compose.service":g.RELAY},
                   User="node",Cmd=s["command"],Image=s["image"],
                   Env=image["Config"]["Env"]+[k+"="+v for k,v in s["environment"].items()])
        nets = {g.PRIVATE:dict(IPAddress=self.env[g.IP]), g.OUT:{}}
        row = dict(Config=cfg,HostConfig=dict(PortBindings={},ExtraHosts=[],Privileged=False,ReadonlyRootfs=True),
                   NetworkSettings=dict(Networks=nets),Image=image["Id"],State=dict(Health=dict(Status="healthy")),Mounts=[])
        g.verify_live(self.new,g.RELAY,row,image)
        nets["bridge"] = {}
        with self.assertRaises(SystemExit):
            g.verify_live(self.new,g.RELAY,row,image)


if __name__ == "__main__":
    unittest.main()
