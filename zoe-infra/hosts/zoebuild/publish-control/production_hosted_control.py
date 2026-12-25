#!/usr/bin/env python3
"""Canonical production hosting controller; private preparation only.
Public activation stays fenced. Runtime credentials require a separate grant.
The operator installs root-owned source/policy and an isolated rootless engine.
"""
import argparse
import contextlib
import fcntl
import stat
import json
import os
import re
import sys

import publication_state as state_io
import publication_runtime as runtime_core
import production_runtime as runtime
import production_runtime_grants as grants
import production_route_grants as route_grants
from fenced_state import FenceError, require, private_file

RENEWAL_OPERATIONS=('renew-runtime-grant','renew-route-grant')
RENEWAL_STATUS='renewal-owner-status'
RENEWAL_SUBJECT='renewal-service'


def read_renewal_owner(path=None, owner_uid=0):
    # runtime.guard has already validated the root-owned configuration parent.
    # An absent marker preserves the original owner; malformed/untrusted
    # evidence is a denial, never a fallback to the broad management key.
    path=path if path is not None else runtime.CONFIG.parent/'renewal-owner'
    try:fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK|os.O_CLOEXEC)
    except FileNotFoundError:return 'worker'
    with os.fdopen(fd,'rb') as f:
        s=os.fstat(f.fileno())
        require(stat.S_ISREG(s.st_mode) and s.st_uid==owner_uid and stat.S_IMODE(s.st_mode)==0o644 and s.st_nlink==1 and s.st_size<=12,'HOSTING_RENEWAL_OWNER_FILE')
        raw=f.read(13)
    require(raw in (b'worker\n',b'independent\n'),'HOSTING_RENEWAL_OWNER_VALUE')
    return raw.decode('ascii').strip()


@contextlib.contextmanager
def renewal_owner_lock(home):
    # All grant writes share the same owner fence; separate project mutation
    # locks still protect per-project installs. A future canonical enrollment
    # transaction must hold LOCK_EX on this exact inode before replacing the
    # root-owned marker. No global serialization of independent grant writes.
    fd=os.open(runtime.Path(home)/'.zoebuild-renewal-owner.lock',os.O_RDWR|os.O_CREAT|os.O_NOFOLLOW|os.O_CLOEXEC|os.O_NONBLOCK,0o600)
    try:
        private_file(fd);fcntl.flock(fd,fcntl.LOCK_SH);yield
    finally:os.close(fd)


def require_renewal_owner(owner,renewal_only):
    require(owner==('independent' if renewal_only else 'worker'),'HOSTING_RENEWAL_OWNER_DENIED')


def ssh_arguments(command,renewal_only=False):
    # The operator's restricted authorized_keys command runs this exact adapter.
    # Never evaluate SSH_ORIGINAL_COMMAND as shell syntax or expose a public
    # activation command. Admission initializes only a genuinely empty root.
    if command==RENEWAL_STATUS+' '+RENEWAL_SUBJECT:return [RENEWAL_STATUS,RENEWAL_SUBJECT]
    match=re.fullmatch(r'(admit-runtime|fenced-ack|fenced-apply|prepare-runtime|renew-runtime-grant|renew-route-grant|commit-runtime) ([A-Za-z0-9_][A-Za-z0-9_-]{3,127})',command or '')
    require(match is not None,'PRODUCTION_SSH_COMMAND_DENIED')
    require(not renewal_only or match.group(1) in ('renew-runtime-grant','renew-route-grant'),'PRODUCTION_SSH_COMMAND_DENIED')
    return list(match.groups())


def main():
    remote=sys.argv[1:]
    argv=ssh_arguments(os.environ.get('SSH_ORIGINAL_COMMAND'),renewal_only=remote==['--ssh-renewal']) if remote in (['--ssh'],['--ssh-renewal']) else None
    a=argparse.ArgumentParser();a.add_argument('operation',choices=('admit-runtime','fenced-init','fenced-ack','prepare-runtime','renew-runtime-grant','renew-route-grant','commit-runtime','fenced-apply','install-grants','serve','worker',RENEWAL_STATUS));a.add_argument('project');args=a.parse_args(argv)
    require(args.operation in ('admit-runtime','fenced-ack','fenced-apply','prepare-runtime','renew-runtime-grant','renew-route-grant','commit-runtime',RENEWAL_STATUS),'PRODUCTION_PUBLIC_ACTIVATION_NOT_ADMITTED')
    cfg,p=runtime.guard();project=args.project
    if args.operation==RENEWAL_STATUS:
        require(project==RENEWAL_SUBJECT and sys.stdin.buffer.read(1)==b'','HOSTING_RENEWAL_STATUS_SCOPE')
        with renewal_owner_lock(p.pw_dir):
            result={'protocol':1,'owner':read_renewal_owner()}
        print(json.dumps(result,separators=(',',':')),flush=True);return
    require(runtime_core.ID.fullmatch(project),'HOSTING_PROJECT_INVALID')
    if args.operation=='admit-runtime':
        result=runtime.admit(cfg,p.pw_dir,project,runtime.docker(p.pw_uid),sys.stdin.buffer)
    elif args.operation=='fenced-ack' and project not in cfg['projects']:
        # An unallocated project has no provider generation. Existing roots
        # missing their durable admission are rejected by read_config instead.
        result={'fence':'0','acknowledgement':None}
    else:
        require(project in cfg['projects'],'HOSTING_PROJECT_DENIED')
        base,parent,root=runtime.roots(p.pw_dir,project)
        pcfg={'projectId':project,'image':cfg['image'],'revision':cfg['revision']}
        runtime_core.ROOT=runtime.private_dir(root)
        if args.operation=='fenced-ack':
            state=runtime.reconcile_admission(cfg,project,root);result={'fence':state['fence'],'acknowledgement':state_io.ack(state)}
        elif args.operation=='fenced-apply':
            result=runtime.apply_management(cfg,project,base,root,runtime.docker(p.pw_uid),sys.stdin.buffer)
            runtime.reconcile_admission(cfg,project,root)
        elif args.operation in ('renew-runtime-grant','renew-route-grant'):
            raw=sys.stdin.buffer.read(65537);require(len(raw)<=65536,'HOSTING_GRANT_TOO_LARGE')
            grant=runtime_core.unique_json(raw)
            # Both current and pending DB operations can renew. Never select
            # a candidate merely because one exists: bind to the exact grant.
            with renewal_owner_lock(p.pw_dir),runtime.admission_mutation_lock(base,project):
                require_renewal_owner(read_renewal_owner(),remote==['--ssh-renewal'])
                # Never install a lease using the predecessor observed before
                # an admission supersession. This lock is independent of the
                # capacity lock held during private runtime preparation.
                cfg=runtime.read_config()
                if args.operation=='renew-runtime-grant':
                    entry=cfg['projects'][project]
                    if grant.get('operationId')!=entry['operation']['operationId']:
                        entry=runtime.effective_admission(cfg,project,root)['projects'][project]
                    result=grants.install(root,entry,grant)
                else:
                    result=route_grants.install(root,cfg['projects'][project],grant)
        elif args.operation=='commit-runtime':
            result=runtime.commit(cfg,project,base,root,runtime.docker(p.pw_uid),sys.stdin.buffer)
            runtime.reconcile_admission(cfg,project,root)
        else:result=runtime.prepare(cfg,project,base,parent,root,runtime.docker(p.pw_uid),sys.stdin.buffer)
    print(json.dumps(result,separators=(',',':')),flush=True)

def control_failure_detail(error):
    """Emit only the fixed exception class and a closed FenceError code shape.
    Never print raw messages, tokens, paths or request/source bytes."""
    lines=['PRODUCTION_CONTROL_FAILED='+type(error).__name__]
    if isinstance(error,FenceError):
        args=error.args
        if len(args)==1 and isinstance(args[0],str) and re.fullmatch(r'[A-Z][A-Z0-9_]{2,95}',args[0]):
            lines.append('PRODUCTION_CONTROL_FENCE_CODE='+args[0])
    return lines

if __name__=='__main__':
    try:main()
    except Exception as e:
        for line in control_failure_detail(e):print(line,file=sys.stderr)
        raise SystemExit(1)
