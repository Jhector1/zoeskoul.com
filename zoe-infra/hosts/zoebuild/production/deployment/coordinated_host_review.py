"""Read-only coordinated Accounts/Payment host and migration evidence.

Executed through the existing release_preflight operator transport. Never
stage services, install roles, change ingress or authorize a cutover.
"""
import hashlib
import json
import os
from pathlib import Path
import re
import socket
import stat
import subprocess
import sys

D = ['/usr/bin/docker', '--host', 'unix:///var/run/docker.sock']
PG = 'zoeskoul-postgres17'
WEB = 'zoeskoul-web'
APP = 'zoebuild-web-zoebuild-1'
REQUIRED = (WEB, APP, 'zoebuild-web-zoebuild-generation-worker-1',
            'zoebuild-web-zoebuild-private-authority-1',
            'zoebuild-web-zoebuild-ingress-signer-1',
            'zoebuild-web-zoebuild-hosted-renewal-1',
            'zoeskoul-social-challenge-scheduler', PG, 'edge-caddy',
            'keycloak', 'zoeskoul-build-handoff-redis-1')
PAYMENT_MIGRATIONS = {'20261228090000_payment_authority', '20261229090000_payment_fence'}
ENV_KEYS = ('AUTH_URL', 'NEXTAUTH_URL', 'AUTH_SECRET', 'NEXTAUTH_SECRET',
            'DATABASE_URL', 'ZOEBUILD_SECRET_MASTER_KEY_B64',
            'LEARNOIR_STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET',
            'PAYMENT_INTERNAL_ORIGIN', 'PAYMENT_KEY_WEB', 'PAYMENT_KEY_ZOEBUILD',
            'PAYMENT_PLATFORM_GENERATION', 'PAYMENT_MERCHANT_GENERATION',
            'PAYMENT_DELEGATION', 'PAYMENT_STORE_DELEGATION',
            'ZOESKOUL_ACCOUNTS_CENTRAL_PROD', 'ZOESKOUL_ACCOUNTS_ENTRY_ENABLED',
            'ZOESKOUL_ACCOUNTS_CENTRAL_STAGING', 'ZOESKOUL_ACCOUNTS_CENTRAL_DEV')


def need(ok, reason):
    if not ok:
        raise RuntimeError(reason)


def run(args):
    return subprocess.check_output(args, text=True, stdin=subprocess.DEVNULL,
                                   stderr=subprocess.DEVNULL, timeout=60).strip()


def docker(*args):
    return run(D + list(args))


def sql(query):
    return json.loads(docker('exec', '-u', 'postgres', '-e',
        'PGOPTIONS=-c default_transaction_read_only=on -c statement_timeout=30000',
        PG, 'psql', '-XAtqw', '-v', 'ON_ERROR_STOP=1', '-d', 'zoeskoul', '-c', query))


def env_map(row):
    result = {}
    for entry in row['Config'].get('Env') or []:
        key, sep, value = entry.partition('=')
        need(sep and key not in result, 'COORDINATED_DUPLICATE_ENV')
        result[key] = value
    return result


def snapshot(rows):
    result = {}
    for row in rows:
        name = row['Name'].lstrip('/')
        state = row['State']
        labels = row['Config'].get('Labels') or {}
        need(name not in result and re.fullmatch('[0-9a-f]{64}', row['Id'])
             and re.fullmatch('sha256:[0-9a-f]{64}', row['Image']), 'COORDINATED_CONTAINER_IDENTITY')
        result[name] = {'id': row['Id'], 'image_id': row['Image'],
                        'state': state['Status'], 'started_at': state['StartedAt'],
                        'health': (state.get('Health') or {}).get('Status'),
                        'restarts': row['RestartCount'],
                        'project': labels.get('com.docker.compose.project'),
                        'service': labels.get('com.docker.compose.service'),
                        'networks': sorted(row['NetworkSettings']['Networks']),
                        'published_ports': sorted(k for k,v in (row['NetworkSettings'].get('Ports') or {}).items() if v)}
        if name in REQUIRED or labels.get('com.docker.compose.service') in ('accounts','payment'):
            env = env_map(row)
            result[name].update({
                'compose_files': labels.get('com.docker.compose.project.config_files'),
                'compose_directory': labels.get('com.docker.compose.project.working_dir'),
                'mount_targets': sorted((m['Destination'], m['RW']) for m in row.get('Mounts', [])),
                'env_present': {k:bool(env.get(k)) for k in ENV_KEYS},
                'stripe_live_key_format': env.get('LEARNOIR_STRIPE_SECRET_KEY','').startswith('sk_live_'),
                'central_prod_enabled': env.get('ZOESKOUL_ACCOUNTS_CENTRAL_PROD') == 'true',
                'central_staging_enabled': env.get('ZOESKOUL_ACCOUNTS_CENTRAL_STAGING') == 'true',
                'central_dev_enabled': env.get('ZOESKOUL_ACCOUNTS_CENTRAL_DEV') == 'true',
            })
    return result


def containers():
    ids = docker('ps','-aq','--no-trunc').splitlines()
    need(bool(ids), 'COORDINATED_EMPTY_HOST')
    return json.loads(docker('container','inspect', *ids))


def edge_file(rows):
    edge = next(row for row in rows if row['Name'] == '/edge-caddy')
    mounts = [m for m in edge['Mounts'] if m['Destination'] == '/etc/caddy/Caddyfile']
    need(len(mounts)==1 and not mounts[0]['RW'] and mounts[0]['Type']=='bind', 'COORDINATED_EDGE_CONFIG_MOUNT')
    path = Path(mounts[0]['Source'])
    # Read the installed file, never print its contents or environment.
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, 'rb') as f:
        info = os.fstat(f.fileno())
        need(stat.S_ISREG(info.st_mode) and 0 < info.st_size <= 4*1024*1024, 'COORDINATED_EDGE_CONFIG_FILE')
        data = f.read(4*1024*1024+1)
        need(len(data)==info.st_size, 'COORDINATED_EDGE_CONFIG_DRIFT')
    return {'path':str(path),'sha256':hashlib.sha256(data).hexdigest()}


def networks():
    ids = docker('network','ls','-q').splitlines()
    result = {}
    for row in json.loads(docker('network','inspect',*ids)):
        name = row['Name']
        result[name] = {'id':row['Id'], 'internal':row['Internal'], 'driver':row['Driver'],
                        'members':sorted(c['Name'] for c in (row.get('Containers') or {}).values())}
    return result


DB_SQL = '''SELECT json_build_object(
 'database',current_database(),'system_id',(SELECT system_identifier::text FROM pg_control_system()),
 'version',current_setting('server_version_num')::int,'replica',pg_is_in_recovery(),
 'read_only',current_setting('transaction_read_only'),
 'authority_table',to_regclass('public."PaymentAuthority"') IS NOT NULL,
 'admission_table',to_regclass('public."PaymentAdmission"') IS NOT NULL,
 'migrations',(SELECT coalesce(json_agg(json_build_object('name',migration_name,'checksum',checksum,
 'state',CASE WHEN rolled_back_at IS NOT NULL THEN 'rolled_back' WHEN finished_at IS NULL THEN 'unfinished' ELSE 'applied' END)
 ORDER BY migration_name,started_at),'[]'::json) FROM public._prisma_migrations),
 'payment_roles',(SELECT coalesce(json_agg(json_build_object('name',rolname,'login',rolcanlogin,
 'superuser',rolsuper,'bypassrls',rolbypassrls,'createdb',rolcreatedb,'createrole',rolcreaterole) ORDER BY rolname),'[]'::json)
 FROM pg_roles WHERE rolname IN ('zoeskoul_payment','zoe_payment_product','zoe_payment_runtime','zoe_payment_operator','zoe_payment_import'))
)'''


def migration_review(db, source):
    applied, unfinished, duplicates = {}, [], []
    for row in db['migrations']:
        name, digest, state = row['name'], row['checksum'], row['state']
        need(re.fullmatch('[A-Za-z0-9_-]+',name) and re.fullmatch('[0-9a-f]{64}',digest), 'COORDINATED_MIGRATION_ROW')
        if state == 'applied':
            if name in applied: duplicates.append(name)
            applied[name] = digest
        elif state == 'unfinished': unfinished.append(name)
        else: need(state == 'rolled_back','COORDINATED_MIGRATION_STATE')
    return {'pending':sorted(source.keys()-applied.keys()), 'unexpected':sorted(applied.keys()-source.keys()),
            'checksum_mismatch':sorted(n for n in applied.keys() & source.keys() if applied[n]!=source[n]),
            'unfinished':sorted(unfinished), 'duplicates':sorted(duplicates)}


def blockers(host, migration):
    result = ['COORDINATED_ACTIVATION_EXECUTOR_REQUIRED', 'ACCOUNTS_PROVIDER_AND_SECRET_REVIEW_REQUIRED',
              'PAYMENT_PRIVATE_TLS_EGRESS_AND_WEBHOOK_REVIEW_REQUIRED', 'FINANCIAL_WRITER_FENCE_AND_DRAIN_REQUIRED',
              'DATABASE_BACKUP_RESTORE_REHEARSAL_REQUIRED', 'IMMUTABLE_FIVE_IMAGE_CANDIDATE_REQUIRED']
    if any(migration[k] for k in ('unexpected','checksum_mismatch','unfinished','duplicates')):
        result.append('PRODUCTION_MIGRATION_LEDGER_DRIFT')
    if set(migration['pending']) != PAYMENT_MIGRATIONS:
        result.append('PAYMENT_MIGRATION_SCOPE_REVIEW_REQUIRED')
    if host['database']['authority_table'] or host['database']['admission_table']:
        result.append('EXISTING_PAYMENT_AUTHORITY_RECOVERY_REVIEW_REQUIRED')
    for name in REQUIRED:
        c=host['containers'].get(name)
        if not c or c['state']!='running' or (c['health'] != 'healthy' and not (name in ('zoeskoul-social-challenge-scheduler','edge-caddy','keycloak') and c['health'] is None)):
            result.append('SERVICE_NOT_READY:'+name)
    for name in ('zoeskoul-payment','zoeskoul-accounts'):
        if name in host['containers']:
            result.append('EXISTING_COORDINATED_SERVICE_REVIEW_REQUIRED:'+name)
    return sorted(result)


def remote_main(hostname, system_id):
    need(os.geteuid()==0 and socket.gethostname().split('.')[0]==hostname and hostname=='zile-digital', 'COORDINATED_WRONG_HOST')
    need(not os.environ.get('DOCKER_HOST') and not os.environ.get('DOCKER_CONTEXT'), 'COORDINATED_DOCKER_OVERRIDE')
    rows = containers()
    initial = snapshot(rows)
    need(set(REQUIRED)<=initial.keys(), 'COORDINATED_REQUIRED_SERVICES')
    edge = edge_file(rows)
    net = networks()
    database = sql(DB_SQL)
    need(database['database']=='zoeskoul' and database['system_id']==system_id and
         database['version']//10000==17 and database['replica'] is False and database['read_only']=='on',
         'COORDINATED_DATABASE_IDENTITY')
    # Do not perform authority admission even as a readiness probe.
    if database['authority_table']:
        database['authority'] = sql('SELECT coalesce(json_agg(json_build_object(\'domain\',domain,\'owner\',owner,\'generation\',generation,\'environment\',environment) ORDER BY domain),\'[]\'::json) FROM public."PaymentAuthority"')
    if database['admission_table']:
        database['admissions'] = sql('SELECT coalesce(json_agg(t),\'[]\'::json) FROM (SELECT domain,generation,count(*) AS count FROM public."PaymentAdmission" GROUP BY domain,generation ORDER BY domain,generation) t')
    # Recheck the migration ledger and roles before publishing the observation.
    # The authority/admission reads remain observations, not a drain fence.
    need(sql(DB_SQL)=={k:v for k,v in database.items() if k not in ('authority','admissions')}, 'COORDINATED_DATABASE_DRIFT')
    after = containers()
    need(snapshot(after)==initial and edge_file(after)==edge and networks()==net, 'COORDINATED_HOST_DRIFT')
    disk = os.statvfs('/')
    print('COORDINATED_HOST_OBSERVATION='+json.dumps({'host':hostname,'containers':initial,'networks':net,'edge':edge,
          'database':database,'available_bytes':disk.f_bavail*disk.f_frsize},sort_keys=True,separators=(',',':')))
    print('PRODUCTION_MUTATED=NO')


if __name__=='__main__':
    try:
        remote_main(*sys.argv[1:])
    except (RuntimeError, OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError) as exc:
        # Never print subprocess arguments, SQL output, or Docker inspection data.
        print('COORDINATED_HOST_BLOCKED='+ (str(exc) if isinstance(exc,RuntimeError) else type(exc).__name__),file=sys.stderr)
        sys.exit(1)
