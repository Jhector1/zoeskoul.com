"""The only database writes permitted by the coordinated executor."""

import base64
import hashlib
import hmac
import json
import os
import re
import subprocess
from urllib.parse import urlsplit, unquote

import checks
import coordinated_host_review as review
import cutover_operations as operations
import migration_authority as authority
from coordinated_journal import digest
from deploy import require as need

SYSTEM = '7710090622432636966'
LEDGER = '4c34714a93d9a26e7f40c0c4630419aaaa83c57c210a3a2ec62c0d2c89d97a0b'
MIGRATIONS = {
    '20261228090000_payment_authority': '8147d508f38c52825866ee13d6140f0cb5d0e3293f73237e3491798798892a25',
    '20261229090000_payment_fence': '1480c0b833d41caf3a45fe152f0bf64062acd672764aa3a7589ad4a89b86265e',
}
RUNTIME = 'zoeskoul_payment'
OPERATOR = 'zoeskoul_payment_operator'
APP = 'zoeskoul_app'
DOMAINS = ('platform', 'merchant')
TRANSITIONS = [
    (domain, generation, owner) for generation, owner in ((1, 'frozen'), (2, 'payment')) for domain in DOMAINS
]

# V20E20R2, combined with roles.sql in ONE transaction. No clone secrets.
SCOPED = """

CREATE ROLE zoeskoul_payment LOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE zoeskoul_payment_operator LOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
GRANT CONNECT ON DATABASE zoeskoul TO zoeskoul_payment,zoeskoul_payment_operator;
-- Capture role defaults separately: PostgreSQL 17 uses per-membership
-- INHERIT, not membership alone, for effective privileges.
GRANT zoe_payment_product TO zoeskoul_app WITH INHERIT TRUE, SET FALSE, ADMIN FALSE;
GRANT zoe_payment_runtime TO zoeskoul_payment WITH INHERIT TRUE, SET FALSE, ADMIN FALSE;
GRANT zoe_payment_operator TO zoeskoul_payment_operator WITH INHERIT TRUE, SET FALSE, ADMIN FALSE;
-- Remove only direct obsolete grants on the exact seven tables that the
-- committed audit requires to be read-only for the product identity.
DO $acl$
DECLARE t text; c record;
BEGIN
 FOREACH t IN ARRAY ARRAY['Subscription','StripeEvent','PlatformBillingIdentity','MerchantPayment','MerchantRefund','PaymentConnection','PaymentArchive'] LOOP
  EXECUTE format('REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.%I FROM zoeskoul_app',t);
  FOR c IN SELECT attname FROM pg_attribute WHERE attrelid=format('public.%I',t)::regclass AND attnum>0 AND NOT attisdropped LOOP
   EXECUTE format('REVOKE INSERT (%I), UPDATE (%I) ON TABLE public.%I FROM zoeskoul_app',c.attname,c.attname,t);
  END LOOP;
 END LOOP;
END $acl$;

REVOKE CREATE ON SCHEMA public FROM zoeskoul_app RESTRICT;
REVOKE INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER ON public."PaymentAuthority" FROM zoeskoul_app RESTRICT;
REVOKE INSERT,UPDATE,DELETE,TRUNCATE ON public."PaymentAdmission",public."PaymentAuthorityAudit" FROM zoeskoul_app RESTRICT;
REVOKE SELECT,INSERT,UPDATE,DELETE,TRUNCATE ON public."PaymentCredential" FROM zoeskoul_app RESTRICT;
REVOKE EXECUTE ON FUNCTION public.payment_transition(text,integer,text,text),public.payment_abandon(uuid,text) FROM zoeskoul_app RESTRICT;
DO $direct_columns$
DECLARE c record;
BEGIN
 FOR c IN SELECT cl.relname,at.attname FROM pg_class cl JOIN pg_attribute at ON at.attrelid=cl.oid WHERE cl.relnamespace='public'::regnamespace AND cl.relname IN ('PaymentAuthority','PaymentAdmission','PaymentAuthorityAudit','PaymentCredential') AND at.attnum>0 AND NOT at.attisdropped LOOP
   EXECUTE format('REVOKE INSERT (%I),UPDATE (%I) ON TABLE public.%I FROM zoeskoul_app RESTRICT',c.attname,c.attname,c.relname);
   IF c.relname='PaymentCredential' THEN
     EXECUTE format('REVOKE SELECT (%I) ON TABLE public.%I FROM zoeskoul_app RESTRICT',c.attname,c.relname);
   END IF;
 END LOOP;
END $direct_columns$;
"""

EFFECTIVE = """
SELECT json_agg(json_build_array(l.rolname,m.inherit_option,m.set_option,m.admin_option,
 pg_has_role(l.oid,g.oid,'USAGE'),l.rolcanlogin AND NOT l.rolsuper AND NOT l.rolcreatedb
 AND NOT l.rolcreaterole AND NOT l.rolreplication AND NOT l.rolbypassrls,
 has_function_privilege(l.oid,'public.payment_transition(text,integer,text,text)','EXECUTE'),
 has_function_privilege(l.oid,'public.payment_enter(text,uuid,text,text,text,text,text)','EXECUTE'),
 has_function_privilege(l.oid,'public.payment_leave(uuid)','EXECUTE'),
 has_table_privilege(l.oid,'public."PaymentAuthority"','SELECT')) ORDER BY l.rolname)
FROM (VALUES ('zoeskoul_app','zoe_payment_product'),('zoeskoul_payment','zoe_payment_runtime'),
 ('zoeskoul_payment_operator','zoe_payment_operator')) AS t(login,groupname)
JOIN pg_roles l ON l.rolname=t.login JOIN pg_roles g ON g.rolname=t.groupname
JOIN pg_auth_members m ON m.member=l.oid AND m.roleid=g.oid;
"""

AUTHORITY = """
SELECT json_build_object('rows',coalesce((SELECT json_agg(json_build_array(domain,generation,owner,
 environment) ORDER BY domain) FROM public."PaymentAuthority"),'[]'),
 'audit',coalesce((SELECT json_agg(json_build_array(domain,generation,action,actor) ORDER BY id)
 FROM public."PaymentAuthorityAudit"),'[]'),
 'admissions',(SELECT count(*) FROM public."PaymentAdmission"));
"""


def ledger(db, inventory):
    need(
        db['system_id'] == SYSTEM
        and db['database'] == 'zoeskoul'
        and db['version'] // 10000 == 17
        and db['replica'] is False
        and db['read_only'] == 'on',
        'DATABASE_IDENTITY',
    )
    need(MIGRATIONS.items() <= inventory.items(), 'MIGRATION_BYTES')
    delta = review.migration_review(db, inventory)
    rows = db['migrations']
    previous = sorted(
        '\t'.join(r[k] for k in ('name', 'checksum', 'state')) for r in rows if r['name'] not in MIGRATIONS
    )
    need(
        hashlib.sha256(('\n'.join(previous) + '\n').encode()).hexdigest() == LEDGER
        and all(r['state'] == 'applied' for r in rows if r['name'] in MIGRATIONS)
        and not any(v for k, v in delta.items() if k != 'pending'),
        'LEDGER_DRIFT',
    )
    for n in range(3):
        if delta['pending'] == list(MIGRATIONS)[n:]:
            need(
                db['authority_table'] is (n >= 1) and db['admission_table'] is (n == 2), 'SCHEMA_LEDGER_CONFLICT'
            )
            return n
    raise RuntimeError('UNEXPECTED_MIGRATIONS')


def authority_index(state, require_drained=True):
    admissions = state['admissions']
    need(type(admissions) is int and admissions >= 0, 'PAYMENT_ADMISSION_COUNT')
    need(not require_drained or admissions == 0, 'PAYMENT_NOT_DRAINED')
    for n in range(5):
        rows = {d: [d, g, o, 'live'] for d, g, o in TRANSITIONS[:n]}
        if state['rows'] == sorted(rows.values()) and state['audit'] == [
            [d, g, o, OPERATOR] for d, g, o in TRANSITIONS[:n]
        ]:
            need(admissions == 0 or n == len(TRANSITIONS), 'PAYMENT_NOT_DRAINED')
            return n
    raise RuntimeError('AUTHORITY_DRIFT')


def credential(raw, role):
    value = raw.decode().removesuffix('\n')
    u = urlsplit(value)
    # Preserve the canonical migration descriptor exactly. V20E18 rehearsed
    # sslmode=prefer/disable on the existing private PostgreSQL endpoint.
    # Neither new Payment login may supply connection options.
    options = u.query.split('&') if u.query else []
    allowed = (
        role == authority.LOGIN_ROLE
        and all(x in ('schema=public', 'sslmode=prefer', 'sslmode=disable') for x in options)
        and len({x.split('=', 1)[0] for x in options}) == len(options)
    )
    need(
        not re.search(r'[\s\\]', value)
        and u.scheme == 'postgresql'
        and u.hostname == review.PG
        and u.port == 5432
        and u.username == role
        and u.path == '/zoeskoul'
        and u.password
        and not u.fragment
        and (not options or allowed),
        'LOGIN_DESCRIPTOR',
    )
    if role != authority.LOGIN_ROLE:
        need(re.fullmatch('[A-Za-z0-9_-]{32,128}', unquote(u.password)), 'LOGIN_SECRET_FORMAT')
    return value


def scram(password):
    # PostgreSQL receives a SCRAM verifier over stdin, never a plaintext password in SQL.
    salt = os.urandom(16)
    key = hashlib.pbkdf2_hmac('sha256', password.encode(), salt, 4096)
    stored = hashlib.sha256(hmac.digest(key, b'Client Key', 'sha256')).digest()
    server = hmac.digest(key, b'Server Key', 'sha256')
    a, b, c = [base64.b64encode(x).decode() for x in (salt, stored, server)]
    return f'SCRAM-SHA-256$4096:{a}${b}:{c}'


def role_transaction(roles, urls):
    need(
        roles.count('BEGIN;') == roles.count('COMMIT;') == 1 and roles.rstrip().endswith('COMMIT;'),
        'ROLE_TRANSACTION_SCOPE',
    )
    script = roles.rsplit('COMMIT;', 1)[0] + SCOPED
    passwords = [unquote(urlsplit(credential(urls[r].encode(), r)).password) for r in (RUNTIME, OPERATOR)]
    need(len(set(passwords)) == 2, 'LOGIN_REUSE')
    for role, password in zip((RUNTIME, OPERATOR), passwords):
        script += f"ALTER ROLE {role} PASSWORD '{scram(password)}';\n"
    return script + 'COMMIT;\n'


def command(args, data=b'', timeout=90):
    return subprocess.run(
        args, input=data, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=timeout, check=True
    ).stdout


def psql(script, write=False):
    opts = '-c statement_timeout=90000 -c lock_timeout=5000 -c search_path=public'
    if not write:
        opts += ' -c default_transaction_read_only=on'
    return (
        command(
            checks.D
            + [
                'exec',
                '-i',
                '-u',
                'postgres',
                '-e',
                'PGOPTIONS=' + opts,
                review.PG,
                'psql',
                '-XAtqw',
                '-v',
                'ON_ERROR_STOP=1',
                '-d',
                'zoeskoul',
            ],
            script.encode(),
            150,
        )
        .decode()
        .strip()
    )


def query(script):
    return json.loads(psql(script))


IMAGE_INVENTORY = """
const fs=require('fs'),c=require('crypto'),dir='/app/packages/db/prisma/migrations',out={};
for (const n of fs.readdirSync(dir)) if(n!=='migration_lock.toml')
 out[n]=c.createHash('sha256').update(fs.readFileSync(dir+'/'+n+'/migration.sql')).digest('hex');
if(!fs.existsSync('node_modules/.bin/prisma')||!fs.existsSync('prisma/schema.prisma'))process.exit(1);
console.log(JSON.stringify(out))
"""
LOGIN = """
const {Client}=require('pg'),fs=require('fs');
(async()=>{
 const [url,sql,values]=JSON.parse(fs.readFileSync(0,'utf8'));
 const db=new Client({connectionString:url,connectionTimeoutMillis:8000,statement_timeout:15000});
 await db.connect();
 try {
  await db.query('BEGIN ISOLATION LEVEL READ COMMITTED '+(values.length?'READ WRITE':'READ ONLY'));
  const result=await db.query(sql,values);
  await db.query('COMMIT');
  console.log(JSON.stringify(result.rows));
 }finally{await db.end()}
})().catch(()=>process.exit(1));
"""
IDENTITY = """SELECT current_user AS actor,session_user AS login,current_database() AS db,
 host(inet_server_addr()) AS ip,not pg_is_in_recovery() AS primary_db,
 current_setting('server_version_num')::int/10000 AS major"""
TRANSITION = """SELECT public.payment_transition($1,$2,$3,'live') AS generation
 WHERE session_user='zoeskoul_payment_operator' AND current_user=session_user
 AND current_database()='zoeskoul' AND host(inet_server_addr())=$4
 AND NOT pg_is_in_recovery() AND NOT EXISTS(SELECT FROM public."PaymentAdmission")"""


class Database:
    def __init__(self, image, urls, scripts, inventory, ip):
        self.image, self.urls, self.scripts, self.inventory, self.ip = image, urls, scripts, inventory, ip

    def node(self, script, data=None):
        return json.loads(
            command(
                checks.D
                + [
                    'run',
                    '--rm',
                    '-i',
                    '--pull',
                    'never',
                    '--read-only',
                    '--no-healthcheck',
                    '--network',
                    authority.NET if data else 'none',
                    '--cap-drop',
                    'ALL',
                    '--security-opt',
                    'no-new-privileges',
                    '--pids-limit',
                    '64',
                    '--memory',
                    '256m',
                    '--workdir',
                    '/app/packages/db',
                    '--entrypoint',
                    'node',
                    self.image,
                    '-e',
                    script,
                ],
                json.dumps(data).encode(),
            )
        )

    def login(self, role):
        extra = (
            ",has_schema_privilege(current_user,'public','CREATE') AND "
            "has_table_privilege(current_user,'public._prisma_migrations','INSERT') AS allowed"
            if role == authority.LOGIN_ROLE
            else ''
        )
        need(
            self.node(LOGIN, [self.urls[role], IDENTITY + extra, []])
            == [
                dict(
                    actor=role,
                    login=role,
                    db='zoeskoul',
                    ip=self.ip,
                    primary_db=True,
                    major=17,
                    **({'allowed': True} if extra else {}),
                )
            ],
            'LOGIN_FAILED',
        )

    def verify_source(self):
        need(self.node(IMAGE_INVENTORY) == self.inventory, 'PRISMA_IMAGE_DRIFT')
        self.login(authority.LOGIN_ROLE)

    def status(self, require_drained=True):
        db = query(review.DB_SQL)
        count = ledger(db, self.inventory)
        names = {r['name'] for r in db['payment_roles']}
        if names:
            need(
                count == 2
                and names
                == {
                    RUNTIME,
                    'zoe_payment_product',
                    'zoe_payment_runtime',
                    'zoe_payment_operator',
                    'zoe_payment_import',
                },
                'PARTIAL_ROLE_STATE',
            )
        else:
            need(
                query("SELECT count(*) FROM pg_roles WHERE rolname='zoeskoul_payment_operator'") == 0,
                'EXISTING_OPERATOR',
            )
        return count, bool(names), authority_index(query(AUTHORITY), require_drained=require_drained) if count == 2 else 0

    def migrate(self):
        self.verify_source()
        cmd = operations.migration_command(checks, {'IMAGES': {'app': self.image}})
        cmd[cmd.index('run') + 1 : cmd.index('run') + 1] = ['--name', 'zoeskoul-v20e21-migration']
        command(cmd, self.urls[authority.LOGIN_ROLE].encode() + b'\n', 600)

    def provision(self):
        psql(role_transaction(self.scripts['roles'], self.urls), write=True)

    def audit(self):
        psql(self.scripts['audit-roles'])
        need(
            query(
                '''SELECT NOT EXISTS (
            SELECT FROM pg_roles WHERE rolname='zoebuild_hosted_renewal' AND
            (rolsuper OR rolcreaterole OR rolbypassrls OR
             pg_has_role(oid,'zoe_payment_runtime','member') OR pg_has_role(oid,'zoe_payment_operator','member')
             OR has_function_privilege(oid,'public.payment_transition(text,integer,text,text)','EXECUTE')
             OR has_table_privilege(oid,'public."Subscription"','INSERT,UPDATE,DELETE,TRUNCATE')
             OR has_table_privilege(oid,'public."StripeEvent"','INSERT,UPDATE,DELETE,TRUNCATE')))
            AND EXISTS(SELECT FROM pg_roles WHERE rolname='zoebuild_hosted_renewal' AND rolcanlogin)'''
            )
            is True,
            'HOSTED_RENEWAL_PRIVILEGES',
        )
        need(
            query(EFFECTIVE)
            == [
                [r, True, False, False, True, True, r == OPERATOR, r != OPERATOR, r != OPERATOR, True]
                for r in (APP, RUNTIME, OPERATOR)
            ],
            'EFFECTIVE_PRIVILEGES',
        )
        for role in (RUNTIME, OPERATOR):
            self.login(role)
        psql(self.scripts['postflight'])

    def transition(self, index):
        need(self.status() == (2, True, index), 'TRANSITION_PRECONDITION')
        d, g, owner = TRANSITIONS[index]
        self.login(OPERATOR)
        need(
            self.node(LOGIN, [self.urls[OPERATOR], TRANSITION, [d, g - 1, owner, self.ip]])
            == [{'generation': g}],
            'TRANSITION_RESULT',
        )
        need(authority_index(query(AUTHORITY)) == index + 1, 'TRANSITION_NOT_CONFIRMED')

    def fingerprint(self):
        result = psql(self.scripts['preflight'])
        need(
            'zoeskoul|postgres|public|f|t' in result.splitlines()
            and result.splitlines()[-1] == '0'
            and any(s.startswith('StripeEvent|') for s in result.splitlines()),
            'FINANCIAL_CHECKS',
        )
        return digest(result.splitlines())
