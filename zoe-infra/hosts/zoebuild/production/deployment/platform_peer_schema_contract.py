"""Immutable combined-release preparation contract, with no host mutation."""
from platform_contract import RELEASE

# These pins are the immutable combined release, not an ordinary routine
# migration plan. The Web transaction exclusively owns the 203 -> 224 SQL.
APP_IMAGE = 'ghcr.io/jhector1/zoeskoul-zoebuild@sha256:a37170e31af4558a29db3233d17fee08eccd85765412f267d8eb4e6b7c346e88'
RUNNER_IMAGE = 'ghcr.io/jhector1/zoeskoul-runner@sha256:870f8b76ace3e0e358bdb5eddc79e1b9527ae5f65fcad184ef54dd245104e18d'
INVENTORY_SHA = '26dbdb5bfb7913a26724ea6069416939bd94410e296d824ba5a55795d1aa3d5c'
FIRST = '20261230160000_zoemail_project_catalog'
BASELINE_COUNT = 203
TARGET_COUNT = 224
BASELINE_SHA = '867fcf9b05aafb8259e4070142b0ac5e0c7d6008e6b1c87ec73196e62cf78c00'
PENDING_SHA = 'a2ac94719aee141456d1f93ecefe18e6e2ff9d8368379f502e168547b0148262'


def _digest(value):
    import hashlib, json
    return hashlib.sha256(json.dumps(value,sort_keys=True,separators=(',',':')).encode()).hexdigest()


def _need(ok, message):
    if not ok: raise RuntimeError(message)


def peer_schema_scope(cfg):
    policy=cfg.get('runtime_policy') or {}
    if cfg.get('release')!=RELEASE or policy.get('coordinated_release') is not True:
        return False
    _need(cfg.get('app')==APP_IMAGE and cfg.get('runner')==RUNNER_IMAGE
          and policy.get('retain_published_runtimes') is True
          and not any(k in cfg for k in ('migration_plan','post_schema_plan','hosting_plan')),
          'PLATFORM_PEER_SCHEMA_SCOPE')
    return True


def partition(candidate):
    _need(isinstance(candidate,dict) and len(candidate)==TARGET_COUNT
          and _digest(candidate)==INVENTORY_SHA,'PLATFORM_PEER_CANDIDATE_INVENTORY')
    old={k:v for k,v in candidate.items() if k<FIRST}
    pending={k:v for k,v in candidate.items() if k>=FIRST}
    _need(len(old)==BASELINE_COUNT and _digest(old)==BASELINE_SHA
          and len(pending)==TARGET_COUNT-BASELINE_COUNT and _digest(pending)==PENDING_SHA,
          'PLATFORM_PEER_INVENTORY_PARTITION')
    return old,pending


def verify_peer_ledger(ledger,inventory_sha):
    _need(inventory_sha==INVENTORY_SHA and isinstance(ledger,dict)
          and set(ledger)=={'applied','pending'} and ledger['applied']==BASELINE_COUNT
          and isinstance(ledger['pending'],list),'PLATFORM_PEER_LEDGER_SCOPE')
    rows=ledger['pending']
    _need(len(rows)==TARGET_COUNT-BASELINE_COUNT and all(isinstance(r,dict)
          and set(r)=={'name','sha256'} and isinstance(r['name'],str)
          and isinstance(r['sha256'],str) for r in rows),'PLATFORM_PEER_LEDGER_ROWS')
    names=[r['name'] for r in rows]
    _need(names==sorted(set(names)) and _digest({r['name']:r['sha256'] for r in rows})==PENDING_SHA,
          'PLATFORM_PEER_LEDGER_PENDING_DRIFT')


def web_dispatch_guard(cfg,role,mode):
    # The native routine may bind and approve the peer, but must not submit,
    # run or recover a standalone Web release for this pending-SQL contract.
    if peer_schema_scope(cfg) and role=='web':
        _need(mode in ('transaction-status','transaction-approve'),
              'PLATFORM_COMBINED_WEB_CONTROLLER_REQUIRED')
