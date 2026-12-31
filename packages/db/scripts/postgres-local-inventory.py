#!/usr/bin/env python3
"""Read-only Homebrew cluster inventory. Never starts/stops or migrates any cluster."""
import getpass
import json
import os
from pathlib import Path
import re
import runpy
import subprocess

HERE = Path(__file__).resolve().parent
policy = runpy.run_path(str(HERE / 'postgres-policy.py'))


def inventory(directory, binary):
    major = (directory/'PG_VERSION').read_text().strip()
    if not re.fullmatch(r'[0-9]{2}', major):
        raise ValueError('INVALID_CLUSTER_VERSION')
    result = {'directory': str(directory), 'major': int(major), 'status': 'REVIEW_REQUIRED'}
    pidfile = directory/'postmaster.pid'
    if not pidfile.is_file():
        result['status'] = 'STOPPED_OR_UNVERIFIED'; return result
    lines = pidfile.read_text().splitlines()
    if (len(lines)<5 or not lines[0].isdigit() or not lines[3].isdigit()
            or not 1<=int(lines[3])<=65535 or Path(lines[1]).resolve()!=directory.resolve()
            or not Path(lines[4]).is_absolute()):
        result['status'] = 'INVALID_POSTMASTER_IDENTITY'; return result
    sock = Path(lines[4])
    if not (sock/f'.s.PGSQL.{lines[3]}').is_socket():
        result['status'] = 'SOCKET_UNAVAILABLE'; return result
    env = {k:os.environ[k] for k in ('PATH','HOME','TMPDIR') if k in os.environ}
    env.update(LC_ALL='C',PGCONNECT_TIMEOUT='3',PGPASSFILE='/dev/null',PGOPTIONS='-c default_transaction_read_only=on -c statement_timeout=5000')
    cmd=[str(binary/'psql'),'-XAtwq','-v','ON_ERROR_STOP=1','-h',str(sock),'-p',lines[3],'-U',getpass.getuser(),'-d','postgres']
    def sql(query):
        proc=subprocess.run(cmd+['-c',query],env=env,capture_output=True,text=True,timeout=15)
        if proc.returncode: raise RuntimeError('LOCAL_READ_ONLY_CONNECTION_BLOCKED')
        return json.loads(proc.stdout)
    try:
        identity=sql("SELECT json_build_object('directory',current_setting('data_directory'),'major',current_setting('server_version_num')::int/10000,'local',inet_server_addr() IS NULL,'readonly',current_setting('transaction_read_only')='on','port',current_setting('port')::int)")
        if (Path(identity['directory']).resolve()!=directory.resolve() or identity['major']!=int(major)
                or identity['local'] is not True or identity['readonly'] is not True or identity['port']!=int(lines[3])):
            raise RuntimeError('LOCAL_CLUSTER_IDENTITY_MISMATCH')
        # Same explicit socket, port and role. Recheck identity inside the query;
        # no catalog rows returned if the endpoint was replaced between reads.
        # Literal data-directory text comes only from reviewed local filesystem paths.
        expected=str(directory.resolve()).replace("'","''")
        result['databases']=sql(f"""SELECT COALESCE(json_agg(row_to_json(d) ORDER BY d.name),'[]'::json)
         FROM (SELECT datname AS name,pg_get_userbyid(datdba) AS owner,datallowconn AS allows_connections,
         pg_database_size(datname) AS bytes,(SELECT count(*) FROM pg_stat_activity a WHERE a.datname=db.datname AND a.pid<>pg_backend_pid() AND a.backend_type='client backend') AS clients
         FROM pg_database db WHERE NOT datistemplate
          AND current_setting('server_version_num')::int/10000={int(major)}
          AND current_setting('data_directory')='{expected}' AND inet_server_addr() IS NULL
          AND current_setting('transaction_read_only')='on') d""")
        # macOS Homebrew paths are /usr/local/var or /opt/homebrew/var, not /tmp aliases.
        if not result['databases'] or not any(d['name']=='postgres' for d in result['databases']):
            raise RuntimeError('LOCAL_CLUSTER_INVENTORY_INCOMPLETE')
        result['status']='INVENTORIED_READ_ONLY'
        result['port']=int(lines[3])
    except (OSError,RuntimeError,ValueError,subprocess.SubprocessError) as exc:
        result['status']='REVIEW_REQUIRED'
        result['reason']=str(exc) if isinstance(exc,RuntimeError) else type(exc).__name__
        result.pop('databases',None)
    return result


def main():
    binary=policy['discover']()
    found=set()
    for base in (Path('/usr/local/var'),Path('/opt/homebrew/var')):
        for path in sorted(base.glob('postgresql@*')):
            if path.is_dir() and (path/'PG_VERSION').is_file(): found.add(path.resolve())
        path=base/'postgres'
        if path.is_dir() and (path/'PG_VERSION').is_file(): found.add(path.resolve())
    for directory in sorted(found):
        try: print(json.dumps(inventory(directory,binary),sort_keys=True))
        except (OSError,ValueError) as exc:
            print(json.dumps({'directory':str(directory),'status':'REVIEW_REQUIRED','reason':type(exc).__name__}))
    print('LOCAL_CLUSTERS_FOUND='+str(len(found)))
    print('LEGACY_REMOVAL_AUTHORIZED=NO')
    print('LOCAL_INVENTORY_COMPLETE (no writes or service changes)')


if __name__=='__main__': main()
