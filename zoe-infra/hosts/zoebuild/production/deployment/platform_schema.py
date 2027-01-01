"""Database phase of the combined 5e2cf009 release (not an operator entry point).

Only a qualified enclosing activation transaction may call this module, with
its live cross-host fence, migration authority, and durable event journal.
Never dispatch from a standalone CLI or pass a fixture fence on production.
"""
import hashlib
import re
from pathlib import Path

import activation as a
import checks
import coordinated_database as database
import coordinated_host_review as review
import cutover_operations as operations
import hosting_transition as hosting
import migration_authority as authority
from coordinated_journal import private
from deploy import require as need

RELEASE = '5e2cf00959a7cc9d093cc79cc5479e810899bc14'
IMAGE = 'ghcr.io/jhector1/zoeskoul-zoebuild@sha256:a37170e31af4558a29db3233d17fee08eccd85765412f267d8eb4e6b7c346e88'
INVENTORY_SHA = '26dbdb5bfb7913a26724ea6069416939bd94410e296d824ba5a55795d1aa3d5c'
FIRST = '20261230160000_zoemail_project_catalog'
GRANTS = {
    'zoeai': '1166d790bdff65f695b524b527d70c9c8f5fb51d53dfb325e60d96d990a4f1e3',
    'zoestorage': '04427b3ef114e17e73cdaacab75f482d5bf0aac76471b930513bb7069a8dfa1a',
    'zoehosting': 'b09d530138b05cd8d66896f11ed86328052aebd148b2e3493188af4878ed4cc2',
}
AI_PREFLIGHT_SHA = '1f4a2b51085ade8b231d74e7010a8d657bb590c5b317533e25a5aac945b8296b'
PASSWORD_FILES = {
    'zoeai_runtime': '/etc/zoeai/db-password.env',
    'zoestorage_runtime': '/etc/zoestorage/db-password.env',
    'zoehosting_api': '/etc/zoehosting/api-db-password.env',
    'zoehosting_worker': '/etc/zoehosting/worker-db-password.env',
}
ROLES = tuple(sorted(PASSWORD_FILES))
ROLE_SQL = """SELECT COALESCE(json_agg(json_build_object('name',r.rolname,
 'login',r.rolcanlogin,'restricted',NOT (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole
 OR r.rolinherit OR r.rolreplication OR r.rolbypassrls),
 'membership',EXISTS(SELECT FROM pg_auth_members m WHERE m.member=r.oid OR m.roleid=r.oid),
 'schema_create',has_schema_privilege(r.oid,'public','CREATE')) ORDER BY r.rolname),'[]')
 FROM pg_roles r WHERE r.rolname IN ('zoeai_runtime','zoestorage_runtime','zoehosting_api','zoehosting_worker')"""


def inventory(root):
    path = root / 'packages/db/prisma/migrations'
    result = {p.parent.name: hashlib.sha256(p.read_bytes()).hexdigest()
              for p in sorted(path.glob('*/migration.sql'))}
    need(len(result)==224 and a.sha(a.canonical(result))==INVENTORY_SHA, 'PLATFORM_MIGRATION_SOURCE_DRIFT')
    return result


def ledger(db, source):
    need(db['system_id']==database.SYSTEM and db['database']=='zoeskoul' and
         db['version']//10000==17 and db['replica'] is False and db['read_only']=='on',
         'PLATFORM_DATABASE_IDENTITY')
    need(len(source)==224 and a.sha(a.canonical(source))==INVENTORY_SHA,'PLATFORM_MIGRATION_SOURCE_DRIFT')
    delta=review.migration_review(db,source)
    need(not any(v for k,v in delta.items() if k!='pending'),'PLATFORM_MIGRATION_LEDGER_DRIFT')
    # This release was prepared against exactly 203 completed migrations.
    expected=sorted(n for n in source if n>=FIRST)
    need(len(expected)==21,'PLATFORM_MIGRATION_SCOPE')
    if delta['pending']==expected:return 'pending'
    if delta['pending']==[]:return 'applied'
    raise RuntimeError('PLATFORM_PARTIAL_MIGRATION_FORWARD_REVIEW_REQUIRED')


def canonical_grants(root):
    result={}
    for product,pin in GRANTS.items():
        raw=(root/'scripts'/product/'grants.sql').read_bytes()
        need(a.sha(raw)==pin,'PLATFORM_GRANT_SOURCE_DRIFT:'+product)
        result[product]=raw.decode('utf-8')
    raw=(root/'scripts/zoeai/preflight.sql').read_bytes()
    need(a.sha(raw)==AI_PREFLIGHT_SHA,'PLATFORM_AI_PREFLIGHT_SOURCE_DRIFT')
    result['ai_preflight']=raw.decode('utf-8')
    return result


def transaction_body(sql):
    need(sql.count('BEGIN;')==sql.count('COMMIT;')==1 and sql.rstrip().endswith('COMMIT;'),
         'PLATFORM_GRANT_TRANSACTION_SHAPE')
    return sql.replace('BEGIN;', '', 1).rsplit('COMMIT;',1)[0]


def passwords():
    result={}
    for role,name in PASSWORD_FILES.items():
        p=Path(name);private(p.parent,True);private(p)
        match=re.fullmatch(r'DB_PASSWORD=([a-f0-9]{64})\n',p.read_text())
        need(match is not None,'PLATFORM_DATABASE_PASSWORD_FORMAT:'+role)
        result[role]=match.group(1)
    need(len(set(result.values()))==4,'PLATFORM_DATABASE_PASSWORD_REUSE')
    return result


def role_state(rows):
    need(isinstance(rows,list) and all(r['restricted'] is True and r['membership'] is False
         and r['schema_create'] is False for r in rows),'PLATFORM_ROLE_PRIVILEGE_DRIFT')
    names=[r['name'] for r in rows]
    if names==['zoeai_runtime','zoestorage_runtime'] and all(r['login'] is False for r in rows):
        return 'prepared'
    if names==list(ROLES) and all(r['login'] is True for r in rows):return 'active'
    raise RuntimeError('PLATFORM_ROLE_STATE_REVIEW_REQUIRED')


def grant_transaction(grants, secrets):
    need(set(secrets)==set(ROLES) and len(set(secrets.values()))==4 and
         all(re.fullmatch('[a-f0-9]{64}',s) for s in secrets.values()),'PLATFORM_DATABASE_PASSWORD_FORMAT')
    ai=transaction_body(grants['zoeai']).replace(':"runtime_role"','"zoeai_runtime"')
    host=transaction_body(grants['zoehosting'])
    storage=grants['zoestorage']
    # Reuse AI's existing role preflight inside the same transaction,
    # before enabling any login. Do not duplicate its privilege policy.
    preflight=grants['ai_preflight'].replace('BEGIN READ ONLY;', 'BEGIN;',1)
    parts=['BEGIN;',host,ai,storage,'SET LOCAL ROLE zoeai_runtime;',
           transaction_body(preflight),'RESET ROLE;']
    for role in ROLES:
        parts.append(f'GRANT CONNECT ON DATABASE zoeskoul TO {role};')
        parts.append(f"ALTER ROLE {role} LOGIN PASSWORD '{database.scram(secrets[role])}';")
    parts.append('COMMIT;')
    return '\n'.join(parts)


def migrate(root, db, *, assert_fenced, record, events, query=database.query, command=database.command):
    """Run the canonical Prisma CLI only once per durable dispatch intent.

    Caller holds deployment.lock, proves live workload closure and passes the
    exact approved journal events. A partial/unknown outcome stays fenced.
    No automatic ledger repair or partial migration retry.
    """
    source=inventory(root)
    need(db.image==IMAGE and db.inventory==source,'PLATFORM_CANDIDATE_IMAGE_DRIFT')
    assert_fenced()
    db.verify_source()
    state=ledger(query(review.DB_SQL),source)
    if state=='applied':
        need('platform-schema-intent' in events,'PLATFORM_SCHEMA_UNEXPECTED_APPLIED')
        if 'platform-schema-applied' not in events:
            assert_fenced();record('platform-schema-applied',{'inventory':INVENTORY_SHA,'count':224})
        return
    need('platform-schema-intent' not in events and 'platform-schema-applied' not in events,
         'PLATFORM_MIGRATION_DISPATCHED_FORWARD_REVIEW_REQUIRED')
    raw=db.urls[authority.LOGIN_ROLE].encode()
    authority.validate_url(raw)
    need(b'\n' not in raw and b'\r' not in raw,'PLATFORM_MIGRATION_CREDENTIAL_LINE')
    assert_fenced();need(ledger(query(review.DB_SQL),source)=='pending','PLATFORM_LEDGER_DRIFT')
    record('platform-schema-intent',{'inventory':INVENTORY_SHA,'count':21,'image':IMAGE})
    assert_fenced()
    cmd=operations.migration_command(checks,{'IMAGES':{'app':IMAGE}})
    cmd[cmd.index('run')+1:cmd.index('run')+1]=['--name','zoeskoul-platform-5e2cf009-migration']
    try:
        command(cmd,raw+b'\n',600)
    except Exception:
        raise RuntimeError('PLATFORM_PRISMA_FAILED_FORWARD_REVIEW_REQUIRED') from None
    assert_fenced();need(ledger(query(review.DB_SQL),source)=='applied','PLATFORM_SCHEMA_POSTCONDITION')
    record('platform-schema-applied',{'inventory':INVENTORY_SHA,'count':224})


def provision(root, db, *, assert_fenced, record, events, query=database.query,
              psql=database.psql, read_passwords=passwords):
    """Apply exact canonical grants and four LOGINs atomically after migration.

    Existing roles or interrupted outcomes are not silently changed. Every
    successful role is authenticated over the existing private DB network.
    """
    source=inventory(root);grants=canonical_grants(root)
    need(db.image==IMAGE and db.inventory==source,'PLATFORM_CANDIDATE_IMAGE_DRIFT')
    assert_fenced();db.verify_source()
    need('platform-schema-applied' in events and ledger(query(review.DB_SQL),source)=='applied',
         'PLATFORM_SCHEMA_NOT_APPLIED')
    secrets=read_passwords()
    sql=grant_transaction(grants,secrets)
    state=role_state(query(ROLE_SQL))
    if state=='prepared':
        need('platform-grants-intent' not in events and 'platform-grants-applied' not in events,
             'PLATFORM_GRANTS_DISPATCHED_FORWARD_REVIEW_REQUIRED')
        record('platform-grants-intent',{'scripts':GRANTS,'aiPreflight':AI_PREFLIGHT_SHA,'roles':list(ROLES)})
        assert_fenced()
        try:psql(sql,write=True)
        except Exception:raise RuntimeError('PLATFORM_GRANTS_FAILED_FORWARD_REVIEW_REQUIRED') from None
    else:
        need('platform-grants-intent' in events,'PLATFORM_GRANTS_UNEXPECTED_ACTIVE')
    assert_fenced();need(role_state(query(ROLE_SQL))=='active','PLATFORM_GRANTS_POSTCONDITION')
    for role in ROLES:
        url=f'postgresql://{role}:{secrets[role]}@{review.PG}:5432/zoeskoul'
        rows=db.node(database.LOGIN,[url,database.IDENTITY,[]])
        need(rows==[dict(actor=role,login=role,db='zoeskoul',ip=db.ip,primary_db=True,major=17)],
             'PLATFORM_RUNTIME_LOGIN_FAILED:'+role)
    if 'platform-grants-applied' not in events:
        assert_fenced();record('platform-grants-applied',{'roles':list(ROLES)})


def close_initial_hosting(root, db, *, assert_fenced, record, events, query=database.query,
                          psql=database.psql):
    """Close the migration-created embedded gate before first private startup.

    This is an internal phase, not permission to close a live authority.
    The enclosing transaction must prove all legacy writers and peer paths
    are fenced before each SQL operation. Never reconcile an unknown ticket.
    """
    source=inventory(root)
    need(db.image==IMAGE and db.inventory==source,'PLATFORM_CANDIDATE_IMAGE_DRIFT')
    assert_fenced();db.verify_source()
    need('platform-grants-applied' in events and ledger(query(review.DB_SQL),source)=='applied',
         'PLATFORM_HOSTING_SCHEMA_OR_GRANTS_REQUIRED')
    def snapshot():
        value=query("SET timezone='UTC';"+hosting.SNAPSHOT)
        need(isinstance(value,dict) and value['cluster']==database.SYSTEM and
             value['database']=='zoeskoul' and value['schema']==source and
             value['clean'] is True and value['tickets']==[] and
             (value['mode'],value['generation']) in (('embedded',1),('closed',2)),
             'PLATFORM_HOSTING_FIRST_GATE_DRIFT')
        return value
    current=snapshot()
    plan=dict(action='close',target='closed',ticket=None,
              snapshot=dict(current,mode='embedded',generation=1),
              kind='platform-first-enrollment',release=RELEASE,inventory=INVENTORY_SHA,image=IMAGE)
    pin=hosting.digest(plan)
    def receipt():
        return query("SELECT COALESCE((SELECT json_build_object('action',action,'generation',generation,"
                     "'evidence',evidence) FROM public.\"ZoeHostingTransition\" WHERE digest='"+pin+"'),'null'::json)")
    if current['mode']=='embedded':
        need('platform-hosting-close-intent' not in events and
             'platform-hosting-closed' not in events and receipt() is None,
             'PLATFORM_HOSTING_CLOSE_DISPATCHED_FORWARD_REVIEW_REQUIRED')
        record('platform-hosting-close-intent',{'plan':pin})
        assert_fenced()
        try:psql(hosting.transaction(plan),write=True)
        except Exception:raise RuntimeError('PLATFORM_HOSTING_CLOSE_FAILED_FORWARD_REVIEW_REQUIRED') from None
    else:
        need('platform-hosting-close-intent' in events,'PLATFORM_HOSTING_UNEXPECTED_CLOSED')
    assert_fenced()
    need(snapshot()==dict(plan['snapshot'],mode='closed',generation=2) and
         receipt()==dict(action='close',generation=1,evidence=plan),
         'PLATFORM_HOSTING_CLOSE_POSTCONDITION')
    if 'platform-hosting-closed' not in events:
        record('platform-hosting-closed',{'plan':pin,'generation':2})


def adoption(root, expected, *, assert_fenced, record, events, proofs=None, psql=database.psql):
    """Bounded, idempotent metadata adoption. No object writes or deletion."""
    raw=(root/'scripts/zoestorage/inventory.sql').read_bytes()
    need(a.sha(raw)==expected and 'platform-hosting-closed' in events,
         'PLATFORM_ADOPTION_SOURCE_OR_GATE')
    def observe(apply=False):
        assert_fenced()
        out=psql(('\\set apply true\n' if apply else '')+raw.decode(),write=apply)
        assert_fenced()
        report={}
        tail=[]
        for line in out.splitlines():
            fields=line.split('|')
            if fields[0] in ('original','variant','mail'):
                need(not tail and fields[0] not in report and len(fields)==6+int(apply)
                     and all(n.isdigit() for n in fields[1:]),'PLATFORM_ADOPTION_REPORT')
                report[fields[0]]=list(map(int,fields[1:6]))
            else:
                tail.append(line)
        need(tail and re.fullmatch(r'\d+(\|\d+){5}',tail[-1]) and int(tail[-1].split('|')[3])==0
             and all(v[2:4]==[0,0] for v in report.values()),'PLATFORM_STORAGE_UNRESOLVED')
        return (sum(v[4] for v in report.values()),
                a.sha(a.canonical([sorted(tail),{k:v[:4] for k,v in report.items()}])))
    count,pin=observe()
    if 'platform-adoption-intent' not in events:
        record('platform-adoption-intent',dict(conservation=pin,unrecorded=count))
    else:
        need(proofs and proofs['platform-adoption-intent']['conservation']==pin,
             'PLATFORM_ADOPTION_BASELINE_DRIFT')
    while count:
        need('platform-adoption-applied' not in events,'PLATFORM_ADOPTION_DRIFT')
        observe(True)
        after,proof=observe()
        need(proof==pin and 0<count-after<=1000,'PLATFORM_ADOPTION_NO_PROGRESS')
        count=after
    if 'platform-adoption-applied' not in events:
        record('platform-adoption-applied',dict(conservation=pin))
    return pin
