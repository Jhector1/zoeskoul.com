#!/usr/bin/env python3
"""Disposable Unix-socket-only PostgreSQL authority tests; no existing DB URL."""
import concurrent.futures
import os
from pathlib import Path
import subprocess
import tempfile
import uuid

ROOT = Path(__file__).resolve().parents[2]
MIGRATION = ROOT / 'packages/db/prisma/migrations/20270102010000_zoehosting_authority/migration.sql'


def main():
    if os.geteuid() == 0:
        raise RuntimeError('Unprivileged local PostgreSQL user required')
    bindir = Path(os.environ['ZOE_POSTGRES_BIN']).resolve(strict=True)
    env = {k:v for k,v in os.environ.items() if not k.startswith('PG')}
    env['LC_ALL'] = 'C'
    def run(name, *args, **kwargs):
        return subprocess.run([str(bindir/name), *args], env=env, text=True, capture_output=True, timeout=30, **kwargs)
    with tempfile.TemporaryDirectory(prefix='zhgate.', dir='/tmp') as d:
        root = Path(d).resolve()
        data = root/'db'
        result = run('initdb','-D',str(data),'-U','hosting_owner','-A','trust','--no-locale','-E','UTF8')
        assert result.returncode == 0, result.stderr
        port='58449'
        result = run('pg_ctl','-D',str(data),'-o',f"-h '' -k {root} -p {port}",'-l',str(root/'log'),'-w','start')
        assert result.returncode == 0, result.stderr
        try:
            count=0
            def sql(q, actor='hosting_owner', deny=False):
                nonlocal count
                p=run('psql','-XAtq','-v','ON_ERROR_STOP=1','-h',str(root),'-p',port,'-U',actor,'-d','postgres','-c',q)
                if deny:
                    assert p.returncode != 0,(actor,q,p.stdout)
                else:
                    assert p.returncode == 0,(actor,q,p.stderr)
                return p.stdout.strip()
            def eq(q,expected,actor='hosting_owner'):
                nonlocal count
                assert sql(q,actor)==expected,(q,expected,actor)
                count+=1
            def denied(q,actor):
                nonlocal count
                sql(q,actor,deny=True);count+=1
            eq('SHOW listen_addresses','','hosting_owner')
            eq('SHOW data_directory',str(data))
            for role in ('zoeskoul_app','zoehosting_api','zoehosting_worker','rogue'):
                sql(f'CREATE ROLE {role} LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE')
            sql('ALTER DEFAULT PRIVILEGES GRANT ALL ON TABLES TO zoeskoul_app,rogue; ALTER DEFAULT PRIVILEGES GRANT EXECUTE ON FUNCTIONS TO rogue')
            applied=run('psql','-XAtq','-v','ON_ERROR_STOP=1','-h',str(root),'-p',port,'-U','hosting_owner','-d','postgres','-f',str(MIGRATION))
            assert applied.returncode==0,applied.stderr
            def call(name,*args):return 'SELECT public.hosting_authority_'+name+'('+','.join("'"+x+"'" if isinstance(x,str) else str(x) for x in args)+')'
            def ticket():return str(uuid.uuid4())
            a=ticket();b=ticket()
            eq(call('ready','embedded-web'),'t','zoeskoul_app')
            eq(call('ready','private-api'),'f','zoehosting_api')
            eq(call('admit','private-api',b),'f','zoehosting_api')
            denied(call('admit','private-api',b),'zoeskoul_app')
            denied(call('admit','embedded-web',a),'zoehosting_api')
            denied(call('admit','embedded-web',a),'rogue')
            denied(call('change',1,'embedded','closed'),'zoeskoul_app')
            denied(call('change',1,'embedded','closed'),'rogue')
            denied('UPDATE public."ZoeHostingAuthority" SET mode=\'private\'','zoeskoul_app')
            denied('DELETE FROM public."ZoeHostingAdmission"','rogue')
            denied('SELECT * FROM public."ZoeHostingAdmission"','zoehosting_worker')
            sql('GRANT UPDATE ON public."ZoeHostingAuthority" TO zoeskoul_app')
            denied(call('ready','embedded-web'),'zoeskoul_app')
            sql('REVOKE UPDATE ON public."ZoeHostingAuthority" FROM zoeskoul_app')
            eq(call('ready','embedded-web'),'t','zoeskoul_app')
            sql('GRANT UPDATE (mode) ON public."ZoeHostingAuthority" TO zoeskoul_app')
            denied(call('ready','embedded-web'),'zoeskoul_app')
            sql('REVOKE UPDATE (mode) ON public."ZoeHostingAuthority" FROM zoeskoul_app')
            eq(call('ready','embedded-web'),'t','zoeskoul_app')
            denied('BEGIN ISOLATION LEVEL REPEATABLE READ; '+call('admit','embedded-web',a)+'; COMMIT','zoeskoul_app')
            eq(call('admit','embedded-web',a),'t','zoeskoul_app')
            # Independent sessions: duplicate and lost reply do not mint a new ticket.
            denied(call('admit','embedded-web',a),'zoeskoul_app')
            eq('SELECT count(*) FROM public."ZoeHostingAdmission"','1')
            denied(call('change',1,'embedded','private'),'hosting_owner')
            eq(call('change',1,'embedded','closed'),'2')
            eq(call('admit','embedded-worker',b),'f','zoeskoul_app')
            eq(call('admit','private-api',b),'f','zoehosting_api')
            denied(call('change',2,'closed','private'),'hosting_owner')
            eq(call('leave','embedded-worker',a),'f','zoeskoul_app')
            eq(call('leave','private-api',a),'f','zoehosting_api')
            eq(call('leave','embedded-web',a),'t','zoeskoul_app')
            eq(call('leave','embedded-web',a),'f','zoeskoul_app')
            eq(call('change',2,'closed','private'),'3')
            denied(call('change',2,'closed','private'),'hosting_owner')
            eq(call('ready','embedded-worker'),'f','zoeskoul_app')
            eq(call('admit','embedded-web',b),'f','zoeskoul_app')
            eq(call('admit','private-worker',b),'t','zoehosting_worker')
            eq(call('leave','private-api',b),'f','zoehosting_api')
            eq(call('leave','private-worker',b),'t','zoehosting_worker')
            # Race admission against close. All committed admits are observable
            # after close; no work can enter on the old lane afterward.
            ids=[ticket() for _ in range(16)]
            with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
                tasks=[pool.submit(sql,call('admit','private-api',x),'zoehosting_api') for x in ids[:5]]
                closing=pool.submit(sql,call('change',3,'private','closed'))
                tasks += [pool.submit(sql,call('admit','private-api',x),'zoehosting_api') for x in ids[5:]]
                assert closing.result()=='4'
                results=[f.result() for f in tasks]
            accepted=[x for x,result in zip(ids,results) if result=='t']
            assert all(r in ('t','f') for r in results)
            eq('SELECT count(*) FROM public."ZoeHostingAdmission"',str(len(accepted)))
            eq(call('admit','private-api',ticket()),'f','zoehosting_api')
            eq(call('admit','embedded-web',ticket()),'f','zoeskoul_app')
            for x in accepted:eq(call('leave','private-api',x),'t','zoehosting_api')
            eq(call('change',4,'closed','embedded'),'5')
            eq('SELECT count(*) FROM public."ZoeHostingAdmission"','0')
            eq(call('ready','embedded-worker'),'t','zoeskoul_app')
            eq(call('ready','private-worker'),'f','zoehosting_worker')
            print(f'HOSTING_AUTHORITY_POSTGRES=PASS ({count} assertions plus 16 admission race attempts)')
        finally:
            stopped=run('pg_ctl','-D',str(data),'-m','fast','-w','stop')
            assert stopped.returncode==0,stopped.stderr

if __name__=='__main__':main()
