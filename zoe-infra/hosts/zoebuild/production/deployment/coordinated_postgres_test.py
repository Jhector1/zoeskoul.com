"""Disposable socket-only PostgreSQL integration. No existing connection accepted."""

import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import unittest

import coordinated_database as db

ROOT = Path(__file__).resolve().parents[5]
SCRIPTS = ROOT / 'apps/payment/scripts'
MIGRATIONS = ROOT / 'packages/db/prisma/migrations'


class IsolatedSQL(unittest.TestCase):
    @unittest.skipUnless(shutil.which('initdb') and shutil.which('pg_ctl'), 'requires local PostgreSQL >= 17')
    def test_scoped_grants_and_fence(self):
        with tempfile.TemporaryDirectory(
            prefix='coord-', dir='/private/tmp' if Path('/private/tmp').exists() else '/tmp'
        ) as tmp:
            data = tmp + '/data'
            env = {'PATH': os.environ['PATH'], 'LC_ALL': 'C', 'HOME': tmp}

            def run(*args, sql='', ok=True):
                result = subprocess.run(args, env=env, input=sql, capture_output=True, text=True, timeout=60)
                if ok:
                    self.assertEqual(result.returncode, 0, result.stderr[-800:])
                else:
                    self.assertNotEqual(result.returncode, 0)
                return result.stdout.strip()

            run('initdb', '-D', data, '--no-sync', '--auth-local=trust', '--auth-host=reject', '-U', 'postgres')
            run('pg_ctl', '-D', data, '-l', tmp + '/pg.log', '-o', f"-h '' -k {tmp} -p 56487", '-w', 'start')
            try:

                def sql(script, role='postgres', database='zoeskoul', ok=True):
                    return run(
                        'psql',
                        '-h',
                        tmp,
                        '-p',
                        '56487',
                        '-XAtqw',
                        '-v',
                        'ON_ERROR_STOP=1',
                        '-U',
                        role,
                        '-d',
                        database,
                        sql=script,
                        ok=ok,
                    )

                sql('CREATE DATABASE zoeskoul;', database='postgres')
                roles = (SCRIPTS / 'roles.sql').read_text()
                migrations = [(MIGRATIONS / k / 'migration.sql').read_text() for k in db.MIGRATIONS]
                tables = set(re.findall(r'"([A-Z][A-Za-z0-9]+)"', roles))
                tables -= set(re.findall(r'CREATE TABLE "(\w+)"', migrations[0] + migrations[1]))
                setup = """CREATE ROLE zoeskoul_app LOGIN NOINHERIT;
                CREATE TYPE "CommerceProviderEnvironment" AS ENUM ('live','test');
                GRANT CREATE ON SCHEMA public TO zoeskoul_app;
                CREATE TABLE independent (id int);
                GRANT INSERT ON independent TO zoeskoul_app;
                CREATE FUNCTION zoebuild_reviewed_legacy_subscription(text) RETURNS boolean
                  LANGUAGE SQL AS 'SELECT true';"""
                for table in sorted(tables):
                    setup += f'''CREATE TABLE "{table}" (id text, "ownerId" text, "byteLength" bigint,
                    "stripeCustomerId" text, "billingCheckoutAttemptId" text, "billingCheckoutReservedAt" timestamp,
                    "updatedAt" timestamp, "paymentProviderRef" text, status text, "paymentStatus" text,
                    "placedAt" timestamp, "buildProjectId" text, algorithm varchar, "keyVersion" integer,
                    iv bytea, "authTag" bytea,ciphertext bytea,"storeId" text,environment "CommerceProviderEnvironment",
                    provider text,"credentialsSecretRef" text,"webhookSecretRef" text,"totalMinor" bigint,
                    currency text,"paymentEnvironment" "CommerceProviderEnvironment","paymentProvider" text);'''
                sql(setup + '\n'.join(migrations))
                sql(
                    'GRANT UPDATE ON "Subscription" TO zoeskoul_app; GRANT SELECT(encrypted) ON "PaymentCredential" TO zoeskoul_app;'
                )
                urls = {
                    n: 'postgresql://' + n + ':' + k * 40 + '@zoeskoul-postgres17:5432/zoeskoul'
                    for n, k in [(db.RUNTIME, 'x'), (db.OPERATOR, 'y')]
                }
                sql(db.role_transaction(roles, urls))
                audit = (SCRIPTS / 'audit-roles.sql').read_text()
                sql(audit)
                self.assertEqual(sql("SELECT has_table_privilege('zoeskoul_app','independent','INSERT')"), 't')
                self.assertEqual(
                    json.loads(sql(db.EFFECTIVE)),
                    [
                        [
                            r,
                            True,
                            False,
                            False,
                            True,
                            True,
                            r == db.OPERATOR,
                            r != db.OPERATOR,
                            r != db.OPERATOR,
                            True,
                        ]
                        for r in (db.APP, db.RUNTIME, db.OPERATOR)
                    ],
                )
                for i, (domain, g, owner) in enumerate(db.TRANSITIONS):
                    statement = f"select payment_transition('{domain}',{g-1},'{owner}','live')"
                    sql(statement, db.APP, ok=False)
                    sql(statement, db.RUNTIME, ok=False)
                    self.assertEqual(sql(statement, db.OPERATOR), str(g))
                    self.assertEqual(db.authority_index(json.loads(sql(db.AUTHORITY))), i + 1)
                    sql(statement, db.OPERATOR, ok=False)
                sql((SCRIPTS / 'postflight.sql').read_text())
                sql('GRANT UPDATE ON "Subscription" TO zoeskoul_app')
                sql(audit, ok=False)
            finally:
                run('pg_ctl', '-D', data, '-w', '-m', 'fast', 'stop')
