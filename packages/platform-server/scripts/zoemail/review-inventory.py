"""Offline release check. Does not widen the historical combined-release controller."""
from pathlib import Path
import hashlib
import json
import runpy

root=Path(__file__).resolve().parents[4]
db=root/'packages/db'
migrations=db/'prisma/migrations'
new={'20270102050000_zoemail_activation':'2075011f445e481b52fc59ef5bc61582f484ec2e80aff8cf93ed8da49cc27916',
     '20270102060000_zoemail_directory':'96f4b86ad457d91922dc6666ee59716ed42877e5354400f034188372860649bf'}
new['20270102070000_mail_plan_fence']='09dd1315ad7f228c4c64b76ae92b767b639870d17543b1f26d02292794181920'
new['20270102080000_mail_runtime_order']='aa74610ade1ec50fc04a5853d2ed8febd516de9d4a9b6f10d110f54dc41a7f84'
baseline='26dbdb5bfb7913a26724ea6069416939bd94410e296d824ba5a55795d1aa3d5c'
def digest(rows):
    return hashlib.sha256(json.dumps(rows,sort_keys=True,separators=(',',':')).encode()).hexdigest()
def verify(rows):
    prior={key:value for key,value in rows.items() if key not in new}
    if len(prior)!=224 or digest(prior)!=baseline or rows!={**prior,**new}:
        raise ValueError('Mail inventory drift')
def source():
    manifest=runpy.run_path(str(db/'scripts/bootstrap-fresh-database.py'))['MANIFEST']
    files=[*migrations.glob('*/migration.sql'),migrations/'migration_lock.toml']
    actual={str(f.relative_to(migrations)):hashlib.sha256(f.read_bytes()).hexdigest() for f in files}
    if actual!=manifest:
        raise ValueError('Canonical manifest mismatch')
    rows={key.split('/')[0]:value for key,value in actual.items() if key.endswith('/migration.sql')}
    verify(rows)
    return rows


def successor(rows, ledger):
    """Compare an offline list of applied migration records. Never mutate a database."""
    verify(rows)
    seen = {}
    for row in ledger:
        name = row["name"]
        if row["state"] != "applied" or name in seen or rows.get(name) != row["checksum"]:
            raise ValueError("Unexpected migration record")
        seen[name] = row["checksum"]
    allowed = {
        224: baseline,
        226: "c083eee88ed370a16f98f4ff24210e803daf2bb39b7fd1735a2bdf4566e48fb1",
        228: "7be5b377c9b0d070ca31c5a84c88775363ac921279a20debd3fee68dca73a409",
    }
    if digest(seen) != allowed.get(len(seen)):
        raise ValueError("Partial or unrecognized migration history")
    return sorted(rows.keys() - seen.keys())


if __name__=='__main__':
    import argparse
    parser = argparse.ArgumentParser()
    parser.add_argument("--ledger", type=Path)
    parser.add_argument("--expect-count", type=int, choices=(224, 226, 228))
    args = parser.parse_args()
    rows = source()
    if args.expect_count and not args.ledger:
        parser.error("--expect-count requires --ledger")
    if args.ledger:
        ledger = json.loads(args.ledger.read_text())
        pending = successor(rows, ledger)
        if args.expect_count and len(ledger) != args.expect_count:
            raise ValueError("Unexpected release boundary")
        print(json.dumps({"pending": pending, "checksums": {name: rows[name] for name in pending}}))
    for candidate in [dict(rows,unknown=''),{**rows,next(iter(rows)):''},{**rows,next(iter(new)):''},dict(list(rows.items())[1:])]:
        try:
            verify(candidate)
        except ValueError:
            continue
        raise ValueError('Mutation escaped validation')
    print(f'V2_OFFLINE_INVENTORY=PASS historical=224 added={len(new)} total={len(rows)} negative_controls=4')
    print('canonical_inventory_sha256='+digest(rows))
