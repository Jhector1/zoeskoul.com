"""Read-only Compose and live network gates. Never log config, inspect or tokens."""
import hashlib
import ipaddress
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys

OVERLAY = str(Path(__file__).resolve().with_name("compose.yml"))
RELAY = "payment-upstash-relay"
PRIVATE = "zoeskoul-payment-upstash-private"
OUT = "zoeskoul-payment-upstash-outbound"
BASE = {"zoeskoul-payment-private", "zoeskoul_db_private", "zoeskoul-build-handoff-private",
        "zoeskoul-payment-auth-private", "zoeskoul-stripe-relay-private"}
STRIPE = "api.stripe.com:192.168.64.254"
IMAGE = r"ghcr\.io/jhector1/zoeskoul-payment@sha256:[a-f0-9]{64}"
URL, TOKEN = "UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN"
HOST, IP, PIN = ("PAYMENT_UPSTASH_" + k for k in ("HOST", "RELAY_IP", "ORIGIN_SHA256"))


def need(ok, reason):
    if not ok:
        raise SystemExit("BLOCK " + reason)


def credentials(path, env):
    p = Path(path)
    need(p.is_absolute() and p == p.resolve(strict=True), "secret path")
    with os.fdopen(os.open(p, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as f:
        st = os.fstat(f.fileno())
        need(stat.S_ISREG(st.st_mode) and st.st_uid == os.geteuid() and st.st_nlink == 1
             and stat.S_IMODE(st.st_mode) in (0o400, 0o600) and st.st_size <= 8192, "secret protection")
        lines = f.read().decode("ascii").splitlines()
    values = dict(line.split("=", 1) for line in lines)
    host = env[HOST]
    need(len(lines) == 2 and set(values) == {URL, TOKEN}
         and re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.upstash\.io", host)
         and values[URL] == "https://" + host and re.fullmatch(r"[!-~]+", values[TOKEN])
         and hashlib.sha256(values[URL].encode()).hexdigest() == env[PIN], "approved REST binding")
    return {**values, PIN: env[PIN]}


def hosts(items):
    return sorted(s.replace("=", ":") for s in items)


def networks(doc, svc):
    return {doc["networks"][k]["name"]: v for k, v in svc["networks"].items()}


def validate(old, new, env, secret):
    image, previous = env["PAYMENT_UPSTASH_IMAGE"], env["V22D_PREVIOUS"]
    need(re.fullmatch(IMAGE, image) and re.fullmatch(IMAGE, previous) and image != previous, "digest")
    subnet = ipaddress.IPv4Network(env["PAYMENT_UPSTASH_SUBNET"])
    ip = ipaddress.IPv4Address(env[IP])
    need(any(subnet.subnet_of(ipaddress.IPv4Network(c)) for c in
             ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"))
         and subnet.prefixlen <= 29 and subnet.network_address + 1 < ip < subnet.broadcast_address,
         "relay address")
    a, b = old["services"]["payment"], new["services"]["payment"]
    r = new["services"][RELAY]
    need(RELAY not in old["services"] and old["name"] == new["name"]
         and a["image"] == previous and b["image"] == r["image"] == image, "service identity")
    need(new["services"] == {**old["services"], "payment": b, RELAY: r}
         and all(new["networks"][k] == v for k,v in old["networks"].items()), "unrelated service drift")
    e = a["environment"]
    need(not secret.keys() & e.keys() and e["PAYMENT_RUNTIME"] == "canonical"
         and e["PAYMENT_ENVIRONMENT"] == "live" and e["PAYMENT_DATABASE"] == "zoeskoul"
         and e["NODE_ENV"] == "production" and e["NODE_EXTRA_CA_CERTS"] == "/run/zoe-payment/combined-ca.pem"
         and not any(e.get(k) for k in ("NODE_TLS_REJECT_UNAUTHORIZED", "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"))
         and all(re.fullmatch("[1-9][0-9]*", e["PAYMENT_"+d+"_GENERATION"]) for d in ("MERCHANT","PLATFORM"))
         and b["environment"] == {**e, **secret}, "runtime or generation drift")
    changed = {"image", "environment", "env_file", "networks", "extra_hosts"}
    stable = lambda s: {k: v for k, v in s.items() if k not in changed}
    need(stable(a) == stable(b) and hosts(a["extra_hosts"]) == [STRIPE]
         and hosts(b["extra_hosts"]) == sorted([STRIPE, env[HOST]+":"+env[IP]]), "Payments drift")
    original, candidate = networks(old, a), networks(new, b)
    need(set(original) == BASE and candidate.pop(PRIVATE, False) in (None, {}) and candidate == original,
         "Payments networks")
    private, out = (new["networks"]["payment_upstash_"+n] for n in ("private","outbound"))
    need(private["name"] == PRIVATE and private.get("internal") is True and
         private["ipam"]["config"] == [{"subnet":str(subnet)}] and out["name"] == OUT
         and not out.get("internal") and all(n["driver"] == "bridge" for n in (private,out)), "bridge")
    for s in (b,r):
        need(not any(s.get(k) for k in ("privileged","ports","network_mode","cap_add","devices","dns","build"))
             and s["cap_drop"] == ["ALL"] and "no-new-privileges:true" in s["security_opt"], "isolation")
    need(r["environment"] == {k:env[k] for k in (HOST,IP,PIN)} and r["user"] == "node"
         and r["read_only"] is True and r["command"] == ["node", "/app/payment-upstash-relay.cjs"]
         and not any(r.get(k) for k in ("volumes","secrets","configs","entrypoint","extra_hosts"))
         and set(networks(new,r)) == {PRIVATE,OUT} and networks(new,r)[PRIVATE] == {"ipv4_address":env[IP]},
         "relay confinement")


def output(*args):
    return subprocess.check_output(args, stderr=subprocess.DEVNULL, timeout=45)


def inspect(kind, name):
    return json.loads(output("docker",kind,"inspect",name))[0]


def verify_live(doc, service, row, image):
    spec = doc["services"][service]
    cfg, host, nets = row["Config"], row["HostConfig"], row["NetworkSettings"]["Networks"]
    labels = cfg["Labels"]
    need(labels["com.docker.compose.project"] == doc["name"] and
         labels["com.docker.compose.service"] == service and cfg["Image"] == spec["image"]
         and row["Image"] == image["Id"] and row["State"]["Health"]["Status"] == "healthy", "container")
    env = lambda xs: dict(x.split("=",1) for x in xs)
    need(env(cfg["Env"]) == {**env(image["Config"]["Env"]), **spec["environment"]}
         and set(nets) == set(networks(doc,spec)) and not host["PortBindings"] and not host["Privileged"]
         and hosts(host["ExtraHosts"] or []) == hosts(spec.get("extra_hosts",[])), "runtime contract")
    if service == RELAY:
        need(nets[PRIVATE]["IPAddress"] == spec["environment"][IP] and not row["Mounts"]
             and cfg["User"] == "node" and cfg["Cmd"] == spec["command"] and host["ReadonlyRootfs"], "relay")


def main(stage, *args):
    need(stage in ("plan","relay","verify") and args[:2] == ("docker","compose"), "arguments")
    env = os.environ
    secret = credentials(env["PAYMENT_UPSTASH_FILE"], env)
    proposed = (*args, "-f", OVERLAY)
    config = lambda cmd: json.loads(output(*cmd,"config","--format","json"))
    old, new = config(args), config(proposed)
    validate(old, new, env, secret)
    runtime = old["services"]["payment"]["environment"]
    need(runtime["PAYMENT_DB_SYSTEM_ID"] == runtime["ZOEBUILD_APP_DB_PLATFORM_SYSTEM_ID"] == env["V22D_SYSTEM_ID"]
         and all(runtime["PAYMENT_"+d+"_GENERATION"] == env["V22D_"+d] for d in ("MERCHANT","PLATFORM")),
         "audited cluster or generation")
    image = inspect("image", env["PAYMENT_UPSTASH_IMAGE"])
    revision = env["V22D_REVISION"]
    need(re.fullmatch("[a-f0-9]{40}",revision) and
         image["Config"]["Labels"]["org.opencontainers.image.revision"] == revision, "revision")
    active = stage == "verify"
    pay = inspect("container","zoeskoul-payment")
    verify_live(new if active else old, "payment", pay, image if active else inspect("image",env["V22D_PREVIOUS"]))
    for name in BASE:
        need(inspect("network",name)["Internal"], "public Payments network")
    if stage == "plan":
        present = output("docker","network","ls","--format","{{.Name}}").decode().splitlines()
        need(not {PRIVATE, OUT}.intersection(present), "existing relay networks")
    else:
        rid = output(*proposed,"ps","-q",RELAY).decode().strip()
        need(re.fullmatch("[a-f0-9]{12,64}",rid), "relay id")
        relay = inspect("container",rid)
        verify_live(new, RELAY, relay, image)
        for name in (PRIVATE, OUT):
            n = inspect("network",name)
            expected = {relay["Id"]}
            if name == PRIVATE and active:
                expected.add(pay["Id"])
            need(n["Internal"] == (name == PRIVATE) and n["Driver"] == "bridge"
                 and set(n["Containers"]) == expected, "network membership")
    print("PASS",stage)


if __name__ == "__main__":
    try:
        main(*sys.argv[1:])
    except Exception:
        sys.exit("BLOCK incomplete or invalid Docker/Compose evidence")
