#!/usr/bin/env python3
"""Canonical production hosting controller; private preparation only.
Public activation stays fenced. Runtime credentials require a separate grant.
The operator installs root-owned source/policy and an isolated rootless engine.
"""
import argparse
import json
import os
import re
import sys

import publication_state as state_io
import publication_runtime as runtime_core
import production_runtime as runtime
import production_runtime_grants as grants
import production_route_grants as route_grants
from fenced_state import require


def ssh_arguments(command,renewal_only=False):
    # The operator's restricted authorized_keys command runs this exact adapter.
    # Never evaluate SSH_ORIGINAL_COMMAND as shell syntax or expose a public
    # activation command. Admission initializes only a genuinely empty root.
    match=re.fullmatch(r'(admit-runtime|fenced-ack|fenced-apply|prepare-runtime|renew-runtime-grant|renew-route-grant|commit-runtime) ([A-Za-z0-9_][A-Za-z0-9_-]{3,127})',command or '')
    require(match is not None,'PRODUCTION_SSH_COMMAND_DENIED')
    require(not renewal_only or match.group(1) in ('renew-runtime-grant','renew-route-grant'),'PRODUCTION_SSH_COMMAND_DENIED')
    return list(match.groups())


def main():
    remote=sys.argv[1:]
    argv=ssh_arguments(os.environ.get('SSH_ORIGINAL_COMMAND'),renewal_only=remote==['--ssh-renewal']) if remote in (['--ssh'],['--ssh-renewal']) else None
    a=argparse.ArgumentParser();a.add_argument('operation',choices=('admit-runtime','fenced-init','fenced-ack','prepare-runtime','renew-runtime-grant','renew-route-grant','commit-runtime','fenced-apply','install-grants','serve','worker'));a.add_argument('project');args=a.parse_args(argv)
    require(args.operation in ('admit-runtime','fenced-ack','fenced-apply','prepare-runtime','renew-runtime-grant','renew-route-grant','commit-runtime'),'PRODUCTION_PUBLIC_ACTIVATION_NOT_ADMITTED')
    cfg,p=runtime.guard();project=args.project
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
            with runtime.admission_mutation_lock(base,project):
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

if __name__=='__main__':
    try:main()
    except Exception as e:print('PRODUCTION_CONTROL_FAILED='+type(e).__name__,file=sys.stderr);raise SystemExit(1)
