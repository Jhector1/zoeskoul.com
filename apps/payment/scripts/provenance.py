"""Reconstruct reviewed ZileCommerce inputs from Git objects and pinned local overrides."""
import hashlib
import json
from pathlib import Path
import re
import subprocess
import sys

root = Path(__file__).resolve().parents[1]
repo = Path(sys.argv[1]).resolve()
out = root / "provenance"
manifest = out / "inventory.json"
capture = sys.argv[2:] == ["--capture"]
if capture and manifest.exists():
    raise SystemExit("Inventory already sealed")

def git(*args):
    return subprocess.check_output(["git", "-C", repo, *args])

def check(ok, path):
    if not ok:
        raise SystemExit(f"Provenance mismatch: {path}")

pins = {p.split("../zileCommerce/")[1]: h for h, p in
        (line.split() for line in (root / "zile.sha256").read_text().splitlines())}
if capture:
    rev = git("rev-parse", "HEAD").decode().strip()
    check(rev.startswith("873daaee8"), "HEAD")
    lib = repo / "packages/core/src/lib"
    names = set(pins) | {"packages/db/prisma/schema.prisma"}
    for p in lib.glob("*.ts"):
        if not p.name.endswith(".test.ts") and re.fullmatch(
            r"(merchant-square-.*|payment-handoff|checkout-transaction|commerce-invariants|"
            r"provider-neutral-external-.*|square-sandbox-(?!.*(?:dev|probe|acceptance)).*|stripe-.*)\.ts", p.name):
            names.add(p.relative_to(repo).as_posix())
    out.mkdir(exist_ok=True)
    inventory = {"repository": "zileCommerce", "revision": rev, "files": {}}
else:
    inventory = json.loads(manifest.read_text())
    rev = inventory["revision"]
    names = set(inventory["files"])
    check(set(pins) <= names, "missing retained policy")
tree = {line.split("\t")[1]: line.split()[2] for line in
        git("ls-tree", "-r", rev, "--", *sorted(names)).decode().splitlines()}
for name in sorted(names):
    check(re.fullmatch(r"packages/(core/src/lib/[\w.-]+\.ts|db/prisma/schema\.prisma)",name), name)
    base = git("cat-file","blob",tree[name]) if name in tree else None
    snap = out / (name.split("/")[-1] + ".source")
    if capture:
        path = repo / name
        check(not path.is_symlink() and path.resolve().is_relative_to(repo), name)
        data = path.read_bytes()
        if data != base:
            check(not re.search(r"(?:[sr]k_(?:live|test)_\w{10}|sq0[a-z]+-[A-Za-z0-9_-]{12}|"
                                r"-----BEGIN .*PRIVATE KEY|://[^/\s]+:[^/\s]+@|"
                                r"(?:password|accessToken|clientSecret)\s*[:=]\s*['\"][^'\"]{8})",data.decode(),re.I),name)
            snap.write_bytes(data)
    else:
        data = snap.read_bytes() if inventory["files"][name]["override"] else base
    check(data is not None, name)
    digest = hashlib.sha256(data).hexdigest()
    check(pins.get(name, digest) == digest,name)
    item = {"baseBlob":tree.get(name),"sha256":digest,"bytes":len(data),"override":data!=base}
    if capture:
        inventory["files"][name] = item
    else:
        check(item == inventory["files"][name],name)
if capture:
    manifest.write_text(json.dumps(inventory,indent=2)+"\n")
print("Verified",len(names),"inputs,",sum(i["override"] for i in inventory["files"].values()),"local overrides")
