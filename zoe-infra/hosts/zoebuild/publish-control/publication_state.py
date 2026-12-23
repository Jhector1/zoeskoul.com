"""Shared durable publication state and exact framed artifact identity."""
import os
import stat
import publication_runtime as runtime_core
from dependency_transfer import read_exact
from fenced_state import FencedState, ack, intent, LIMIT, require, private_file

FENCED_MARKER="fenced-mode-v1"
FENCED_STATE="fenced-active-v1.json"
STREAM_MAGIC=b'ZBHOST1\n'
TTL_MS=10_000
SKEW_MS=2_000

def read_private(path,limit=65536):
    fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_CLOEXEC)
    with os.fdopen(fd,"rb") as f:
        st=os.fstat(f.fileno())
        runtime_core.require(stat.S_ISREG(st.st_mode) and st.st_uid==os.getuid() and stat.S_IMODE(st.st_mode)==0o600,"Unsafe private state")
        raw=f.read(limit+1)
    runtime_core.require(len(raw)<=limit,"Private state too large")
    return runtime_core.unique_json(raw)

def fenced_mode():
    # Do not follow symlinks or fall back on inaccessible/corrupted state.
    for name in (FENCED_MARKER,FENCED_STATE):
        try: (runtime_core.ROOT/name).lstat(); return True
        except FileNotFoundError: pass
    return False

def runtime(cfg):
    return FencedState(runtime_core.ROOT, cfg['projectId'])

def initialize(cfg):
    # The state file itself blocks legacy writes immediately. The separate
    # marker keeps them blocked if the state file subsequently goes missing.
    s = runtime(cfg)
    s.initialize_empty()
    with s.locked() as d:
        fd = os.open(FENCED_MARKER, os.O_WRONLY | os.O_CREAT | os.O_EXCL |
                     os.O_NOFOLLOW | os.O_CLOEXEC, 0o600, dir_fd=d)
        with os.fdopen(fd, 'wb') as f:
            f.write(b'fenced-v1\n'); f.flush(); os.fsync(f.fileno())
        os.fsync(d)
    return {'fence': '0', 'acknowledgement': None}

def checked_runtime(cfg):
    require(fenced_mode(), 'FENCED_MODE_NOT_INITIALIZED')
    # Missing, corrupt or unsafe marker/state is never grounds for initialization.
    path = runtime_core.ROOT / FENCED_MARKER
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC)
    from fenced_state import private_file
    with os.fdopen(fd, 'rb') as f:
        private_file(f.fileno())
        require(f.read(32) == b'fenced-v1\n', 'INVALID_FENCED_MARKER')
    return runtime(cfg)

def status(cfg):
    s = checked_runtime(cfg).read()
    return {'fence': s['fence'], 'acknowledgement': ack(s)}

def read_publish_header(cfg,stream):
    """Read the exact ZBHOST1 length and intent without consuming bundle bytes."""
    line=stream.readline(32)
    require(line.endswith(b'\n') and line[:-1].isdigit() and len(line)<=16,'INVALID_BUNDLE_LENGTH')
    n=int(line[:-1]);require(0<n<=runtime_core.MAX_OBJECT,'INVALID_BUNDLE_LENGTH')
    header=stream.readline(LIMIT+2)
    require(header.endswith(b'\n') and len(header)<=LIMIT+1,'INVALID_FRAME')
    op=runtime_core.unique_json(header[:-1]);intent(op,cfg['projectId']);require(op['action']=='publish','INVALID_STREAM_ACTION')
    return op,n

def read_publish_stream(cfg,stream):
    """Compatibility reader for the development provider."""
    op,n=read_publish_header(cfg,stream)
    raw=read_exact(stream,n)
    require(runtime_core.sha(raw)==op['target']['objectSha256'],'BUNDLE_DIGEST_MISMATCH')
    return op,raw

def match_runtime(grant, state):
    if grant is None or state['activation'] is None or state['intent'] is None: return False
    a, op = state['activation'], state['intent']
    return (state['fence'] == grant['fence'] and op['operationId'] == grant['operationId']
            and op['target']['deploymentId'] == grant['deploymentId']
            and all(a[k] == grant[k] for k in ('projectId','sourceVersion','artifactHash','objectSha256','activatedAt')))

def read_runtime(root, project):
    # The record is atomically replaced. Read-only serving need not wait for a
    # potentially long preparation lock. A committed DB grant can only match
    # an already acknowledged, synchronized state; never use this for mutation.
    d = os.open(root, os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW|os.O_CLOEXEC)
    try:
        st = os.fstat(d)
        require(st.st_uid == os.getuid() and stat.S_IMODE(st.st_mode) == 0o700, 'UNSAFE_RUNTIME_ROOT')
        fd = os.open(FENCED_MARKER, os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK|os.O_CLOEXEC, dir_fd=d)
        with os.fdopen(fd,'rb') as f:
            private_file(f.fileno())
            require(f.read(32) == b'fenced-v1\n', 'INVALID_FENCED_MARKER')
        return FencedState(root, project)._read(d)
    finally: os.close(d)
