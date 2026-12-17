"""Private development activation grants. Hostname leases alone never grant fenced access.
A database-issued grant is bounded; it is not an entitlement or a public API.
"""
import datetime
import json
import os
from pathlib import Path
import stat
import tempfile
import time
import fcntl

import control
import hosted_control
from fenced_state import ID, HEX, TOKEN, NAME, FencedState, generation, matches, keys, require, private_file

GRANTS = control.TOOLS / 'hosted-committed-grants-dev.json'
from publication_state import TTL_MS, SKEW_MS, match_runtime, read_runtime
DOMAIN = '.sites.zoebuild.test'


def now_ms():
    return time.time_ns() // 1_000_000


def validate(snapshot, allow, legacy, now):
    require(keys(snapshot, ('issuedAtMs', 'expiresAtMs', 'grants')), 'INVALID_GRANT_SNAPSHOT')
    start, end = snapshot['issuedAtMs'], snapshot['expiresAtMs']
    require(type(start) is int and type(end) is int and start > 0 and end-start == TTL_MS
            and start <= now + SKEW_MS and now < end, 'GRANT_EXPIRED')
    require(keys(allow, ('projectIds',)), 'INVALID_GRANT_SCOPE')
    ids = allow['projectIds']
    require(isinstance(ids, list) and 0 < len(ids) <= hosted_control.MAX_PROJECTS
            and all(matches(ID, x) and x != legacy for x in ids) and len(set(ids)) == len(ids), 'INVALID_GRANT_SCOPE')
    grants = snapshot['grants']
    require(isinstance(grants, dict) and len(grants) <= len(ids), 'INVALID_GRANT_COUNT')
    import re
    seen = set()
    for host, g in grants.items():
        require(isinstance(host, str) and host.endswith(DOMAIN) and re.fullmatch(r'[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?', host[:-len(DOMAIN)]), 'INVALID_GRANT_HOST')
        require(keys(g, ('projectId','deploymentId','operationId','fence','sourceVersion','artifactHash','objectSha256','activatedAt'))
                and isinstance(g['projectId'], str) and g['projectId'] in ids and g['projectId'] not in seen
                and matches(ID, g['deploymentId']) and matches(ID, g['operationId']) and generation(g['fence']) > 0
                and type(g['sourceVersion']) is int and 0 < g['sourceVersion'] <= 2147483647
                and matches(HEX, g['artifactHash']) and matches(HEX, g['objectSha256']) and matches(TOKEN, g['activatedAt']), 'INVALID_GRANT_IDENTITY')
        try: datetime.datetime.fromisoformat(g['activatedAt'])
        except ValueError: require(False, 'INVALID_GRANT_TOKEN')
        seen.add(g['projectId'])
    return grants


def selected(host, project, cfg):
    """Read a fresh database grant. No fallback to a hostname-only snapshot."""
    if not os.path.lexists(GRANTS): return None
    legacy = control.configuration()['projectId']
    require(legacy != project and cfg['projectId'] == project, 'INVALID_GRANT_SCOPE')
    grants = validate(control.read_private(GRANTS), control.read_private(hosted_control.ALLOWLIST), legacy, now_ms())
    g = grants.get(host)
    return g if g is not None and g['projectId'] == project else None




def install(snapshot):
    """Authenticated operator stdin only; atomic, ordered and fail closed."""
    cfg = control.configuration()
    root = GRANTS.parent
    s = root.lstat()
    require(stat.S_ISDIR(s.st_mode) and s.st_uid == os.getuid() and stat.S_IMODE(s.st_mode) == 0o700, 'UNSAFE_GRANT_ROOT')
    fd = os.open(root/'hosted-committed-grants-dev.lock', os.O_RDWR|os.O_CREAT|os.O_NOFOLLOW|os.O_CLOEXEC, 0o600)
    try:
        private_file(fd)
        fcntl.flock(fd, fcntl.LOCK_EX|fcntl.LOCK_NB)
        validate(snapshot, control.read_private(hosted_control.ALLOWLIST), cfg['projectId'], now_ms())
        if os.path.lexists(GRANTS):
            previous = control.read_private(GRANTS)
            require(type(previous.get('issuedAtMs')) is int and previous['issuedAtMs'] < snapshot['issuedAtMs'], 'GRANT_REPLAY')
        tmpfd, tmp = tempfile.mkstemp(prefix='.committed-grants-',dir=root)
        try:
            with os.fdopen(tmpfd,'w') as f:
                json.dump(snapshot,f,separators=(',',':'),allow_nan=False);f.write('\n');f.flush();os.fsync(f.fileno())
            os.replace(tmp,GRANTS)
            d=os.open(root,os.O_RDONLY|os.O_DIRECTORY)
            try: os.fsync(d)
            finally: os.close(d)
        finally:
            if os.path.exists(tmp):os.unlink(tmp)
    finally: os.close(fd)
