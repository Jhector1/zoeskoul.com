"""Disposable local PostgreSQL acceptance for the routine Payment maintenance fence.

The canonical local toolchain must be selected before invoking this test.
Uses the real historical admission migration, with minimal unrelated writer tables.
Never connects to a pre-existing cluster, never uses production credentials.
"""
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import time
import unittest

ROOT = Path(__file__).resolve().parents[5]
MIGRATIONS = ROOT / 'packages/db/prisma/migrations'
OLD = MIGRATIONS / '20261229090000_payment_fence' / 'migration.sql'
NEW = MIGRATIONS / '20261231120000_payment_release_fence' / 'migration.sql'
OPERATOR = 'zoeskoul_payment_operator'
RUNTIME = 'payment_release_test_runtime'
PRODUCT = 'payment_release_test_product'
TOKEN = 'a' * 64
NEXT = 'b' * 64
TICKET = '10000000-0000-4000-8000-000000000001'
OTHER = '10000000-0000-4000-8000-000000000002'


class PaymentReleaseFenceTest(unittest.TestCase):
    def setUp(self):
        directory = os.environ.get('ZOE_POSTGRES_BIN')
        self.assertTrue(directory and Path(directory).is_dir(), 'Source canonical postgres-toolchain.sh first')
        self.bin = Path(directory).resolve()
        for tool in ('initdb', 'pg_ctl', 'psql', 'postgres'):
            self.assertTrue((self.bin / tool).is_file(), f'Missing canonical toolchain: {tool}')
        self.assertNotEqual(os.geteuid(), 0, 'Disposable initdb must run as an ordinary user')
        self.assertRegex(subprocess.check_output([str(self.bin/'postgres'), '--version'], text=True),
                         r'PostgreSQL\) ' + re.escape(os.environ['ZOE_POSTGRES_MAJOR']) + r'\.')
        self.tmp = tempfile.TemporaryDirectory(prefix='pay-release-', dir='/private/tmp' if Path('/private/tmp').exists() else '/tmp')
        self.addCleanup(self.tmp.cleanup)
        self.path = self.tmp.name
        self.data = self.path + '/data'
        self.env = {'PATH': str(self.bin)+':/usr/bin:/bin', 'LC_ALL': 'C', 'HOME': self.path}
        self.port = '56491'  # Unique Unix socket directory, TCP disabled.
        self.run_tool('initdb', '-D', self.data, '--no-sync', '--auth-local=trust', '--auth-host=reject', '-U', 'postgres')
        self.run_tool('pg_ctl', '-D', self.data, '-l', self.path+'/postgres.log', '-o', f"-h '' -k {self.path} -p {self.port}", '-w', 'start')
        self.addCleanup(self.run_tool, 'pg_ctl', '-D', self.data, '-w', '-m', 'fast', 'stop')
        self.sql('CREATE DATABASE zoeskoul;', database='postgres')
        historical = OLD.read_text()
        # Exact original authority-table definition, plus only the unrelated
        # tables that the old migration installs statement-level guards on.
        earlier = (MIGRATIONS/'20261228090000_payment_authority'/'migration.sql').read_text()
        authority = re.search(r'CREATE TABLE "PaymentAuthority"\s*\(.*?\);', earlier, re.S).group()
        targets = set()
        for array in re.findall(r'FOREACH t IN ARRAY ARRAY\[(.*?)\] LOOP', historical, re.S):
            targets.update(re.findall(r"'([A-Za-z0-9]+)'", array))
        targets -= set(re.findall(r'CREATE TABLE "(\w+)"', historical))
        targets.add('PaymentCredential')
        self.sql('CREATE TYPE "CommerceProviderEnvironment" AS ENUM (\'live\',\'test\');\n'+authority+'\n'+
                 '\n'.join(f'CREATE TABLE "{t}" (id text);' for t in sorted(targets))+'\n'+historical)
        fresh = self._testMethodName == 'test_fresh_role_bootstrap_grants'
        if fresh:self.sql(NEW.read_text())
        self.sql('''CREATE ROLE zoe_payment_operator NOLOGIN;
            CREATE ROLE zoe_payment_runtime NOLOGIN;
            CREATE ROLE zoe_payment_product NOLOGIN;
            CREATE ROLE zoeskoul_payment_operator LOGIN IN ROLE zoe_payment_operator;
            CREATE ROLE payment_release_test_runtime LOGIN IN ROLE zoe_payment_runtime;
            CREATE ROLE payment_release_test_product LOGIN IN ROLE zoe_payment_product;
            GRANT EXECUTE ON FUNCTION payment_transition(text,integer,text,text), payment_abandon(uuid,text) TO zoe_payment_operator;
            GRANT EXECUTE ON FUNCTION payment_enter(text,uuid,text,text,text,text,text), payment_leave(uuid) TO zoe_payment_runtime,zoe_payment_product;
            ALTER DEFAULT PRIVILEGES GRANT ALL ON TABLES TO zoe_payment_runtime;
            ALTER DEFAULT PRIVILEGES GRANT EXECUTE ON FUNCTIONS TO zoe_payment_runtime;
        ''')
        if fresh:
            # Reuse the actual provisioning block, not a test-only grant.
            roles = (ROOT/'apps/payment/scripts/roles.sql').read_text()
            provision = re.search(r'DO \$release_acl\$.*?END \$release_acl\$;',roles,re.S).group()
            self.sql(provision)
            self.sql(provision)
        else:self.sql(NEW.read_text())
        for domain in ('platform','merchant'):
            self.assertEqual(self.sql(f"SELECT payment_transition('{domain}',0,'frozen','live')", OPERATOR), '1')
            self.assertEqual(self.sql(f"SELECT payment_transition('{domain}',1,'payment','live')", OPERATOR), '2')
        self.cluster = self.sql('SELECT system_identifier FROM pg_control_system()')

    def run_tool(self, tool, *args, data=None, error=None):
        result = subprocess.run([str(self.bin/tool), *args], env=self.env, input=data, text=True,
                                capture_output=True, timeout=60)
        if error is None:
            self.assertEqual(result.returncode, 0, result.stderr[-1600:])
        else:
            self.assertNotEqual(result.returncode, 0, result.stdout)
            self.assertIn(error, result.stderr)
        return result.stdout.strip()

    def psql_args(self, role, database):
        return ['-h', self.path, '-p', self.port, '-XAtqw', '-v', 'ON_ERROR_STOP=1', '-U', role, '-d', database]

    def sql(self, statement, role='postgres', database='zoeskoul', error=None):
        return self.run_tool('psql', *self.psql_args(role,database), data=statement+'\n', error=error)

    def enter(self, ticket=TICKET, domain='merchant', side='payment'):
        return f"SELECT payment_enter('{domain}','{ticket}','{side}','live','2','{self.cluster}','zoeskoul');"

    def begin(self, token=TOKEN, p=2, m=2):
        return f"SELECT payment_release_fence_begin('{token}',{p},{m});"

    def finish(self, token=TOKEN):
        return f"SELECT payment_release_fence_finish('{token}');"

    def status(self, token=TOKEN):
        return json.loads(self.sql(f"SELECT payment_release_fence_status('{token}');", OPERATOR))

    def authority(self):
        return self.sql('SELECT domain, owner, environment, generation FROM "PaymentAuthority" ORDER BY domain; '
                        'SELECT domain,generation,actor,action FROM "PaymentAuthorityAudit" ORDER BY id;')

    def held_transaction(self, statement, role):
        # Wait for a real held advisory lock, not an arbitrary sleep or timing assumption.
        proc = subprocess.Popen([str(self.bin/'psql'), *self.psql_args(role,'zoeskoul')], env=self.env,
                                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        self.addCleanup(self.close_transaction, proc, False)
        proc.stdin.write('BEGIN;\n'+statement+'\n'); proc.stdin.flush()
        deadline = time.monotonic()+10
        while time.monotonic()<deadline:
            self.assertIsNone(proc.poll(), 'Holding transaction exited unexpectedly')
            if int(self.sql("SELECT count(*) FROM pg_locks WHERE locktype='advisory' AND classid=18002 AND granted")):
                return proc
            time.sleep(.05)
        self.fail('Expected canonical admission lock was never acquired')

    def close_transaction(self, proc, commit):
        if proc.poll() is None:
            try:
                proc.stdin.write(('COMMIT' if commit else 'ROLLBACK')+';\n\\q\n'); proc.stdin.flush()
                out, err = proc.communicate(timeout=10)
                if commit:self.assertEqual(proc.returncode,0,err)
            finally:
                if proc.poll() is None:
                    proc.kill();proc.communicate(timeout=5)

    def test_drain_and_exact_release_without_authority_transition(self):
        original = self.authority()
        self.assertEqual(self.sql(self.enter(),RUNTIME),'payment')
        self.assertEqual(self.sql(self.enter(OTHER,'platform'),RUNTIME),'payment')
        self.assertEqual(self.sql(self.begin(),OPERATOR),'fenced')
        self.assertEqual(self.sql(self.begin(),OPERATOR),'fenced')
        self.assertEqual(self.status(),dict(token=TOKEN,state='fenced',platformGeneration=2,merchantGeneration=2,admissions=2))
        self.sql(self.begin(NEXT),OPERATOR,error='PAYMENT_RELEASE_ALREADY_FENCED')
        self.sql(self.begin(p=3),OPERATOR,error='PAYMENT_RELEASE_AUTHORITY_DRIFT')
        for d in ('merchant','platform'):
            self.sql(self.enter(OTHER,d),RUNTIME,error='PAYMENT_RELEASE_FENCED')
            self.sql(f"SELECT payment_transition('{d}',2,'frozen','live');",OPERATOR,error='PAYMENT_RELEASE_FENCED')
        # Delegation is not a writer ticket. Existing admitted operations may leave.
        self.assertEqual(self.sql(self.enter(OTHER,side='product'),PRODUCT),'delegate')
        self.sql(self.finish(),OPERATOR,error='PAYMENT_RELEASE_NOT_DRAINED')
        self.assertEqual(self.sql(f"SELECT payment_leave('{TICKET}');",RUNTIME),'t')
        self.assertEqual(self.status()['admissions'],1)
        self.sql(self.finish(),OPERATOR,error='PAYMENT_RELEASE_NOT_DRAINED')
        self.assertEqual(self.sql(f"SELECT payment_leave('{OTHER}');",RUNTIME),'t')
        self.assertEqual(self.status()['admissions'],0)
        self.assertEqual(self.sql(self.finish(),OPERATOR),'released')
        self.assertEqual(self.sql(self.finish(),OPERATOR),'released')
        self.assertEqual(self.status()['state'],'released')
        self.sql(self.begin(),OPERATOR,error='PAYMENT_RELEASE_TOKEN_CONFLICT')
        self.assertEqual(self.sql(self.begin(NEXT),OPERATOR),'fenced')
        self.assertEqual(self.sql(self.finish(),OPERATOR),'released')
        self.assertEqual(self.status(NEXT)['state'],'fenced')
        self.assertEqual(self.sql(self.finish(NEXT),OPERATOR),'released')
        self.assertEqual(self.sql(self.enter(),RUNTIME),'payment')
        self.assertEqual(self.authority(),original)

    def test_admission_fence_serialization_both_directions(self):
        proc = self.held_transaction(self.enter(), RUNTIME)
        self.sql(self.begin(),OPERATOR,error='lock timeout')
        self.close_transaction(proc,True)
        self.assertEqual(self.sql(self.begin(),OPERATOR),'fenced')
        self.assertEqual(self.status()['admissions'],1)
        self.assertEqual(self.sql(f"SELECT payment_leave('{TICKET}');",RUNTIME),'t')
        self.assertEqual(self.sql(self.finish(),OPERATOR),'released')
        proc = self.held_transaction(self.begin(NEXT),OPERATOR)
        self.sql(self.enter(OTHER,'platform'),RUNTIME,error='lock timeout')
        self.close_transaction(proc,True)
        self.sql(self.enter(OTHER,'platform'),RUNTIME,error='PAYMENT_RELEASE_FENCED')
        self.assertEqual(self.status(NEXT)['admissions'],0)
        self.assertEqual(self.sql(self.finish(NEXT),OPERATOR),'released')

    def test_fresh_role_bootstrap_grants(self):
        self.assertEqual(self.sql(self.begin(),OPERATOR),'fenced')
        self.sql(self.begin(NEXT),RUNTIME,error='permission denied')
        self.assertEqual(self.status()['admissions'],0)
        self.assertEqual(self.sql(self.finish(),OPERATOR),'released')

    def test_fence_and_ticket_survive_database_restart(self):
        self.assertEqual(self.sql(self.enter(),RUNTIME),'payment')
        self.assertEqual(self.sql(self.begin(),OPERATOR),'fenced')
        self.run_tool('pg_ctl','-D',self.data,'-l',self.path+'/postgres.log','-m','fast','-w','restart')
        self.assertEqual(self.status()['admissions'],1)
        self.sql(self.enter(OTHER),RUNTIME,error='PAYMENT_RELEASE_FENCED')
        self.sql(self.finish(),OPERATOR,error='PAYMENT_RELEASE_NOT_DRAINED')
        self.assertEqual(self.sql(f"SELECT payment_leave('{TICKET}');",RUNTIME),'t')
        self.assertEqual(self.sql(self.finish(),OPERATOR),'released')

    def test_acl_context_and_sticky_tickets(self):
        for role in (RUNTIME,PRODUCT):
            self.sql(self.begin(),role,error='permission denied')
            self.sql(self.finish(),role,error='permission denied')
            self.sql('SELECT * FROM "PaymentReleaseFence";',role,error='permission denied')
        self.sql('SELECT * FROM "PaymentReleaseFence";',OPERATOR,error='permission denied')
        self.sql('BEGIN ISOLATION LEVEL REPEATABLE READ; '+self.begin()+' COMMIT;',OPERATOR,error='PAYMENT_RELEASE_CONTEXT')
        self.sql(self.begin('not-a-token'),OPERATOR,error='PAYMENT_RELEASE_OPERATOR_REQUIRED')
        self.sql(self.finish(),OPERATOR,error='PAYMENT_RELEASE_UNKNOWN_TOKEN')
        self.assertEqual(self.sql(self.enter(),RUNTIME),'payment')
        self.assertEqual(self.sql(self.begin(),OPERATOR),'fenced')
        self.sql(f'UPDATE "PaymentAdmission" SET "reviewAfter"=now()-interval \'1 day\' WHERE id=\'{TICKET}\';')
        self.sql(f"SELECT payment_abandon('{TICKET}','{'f'*64}');",OPERATOR,error='PAYMENT_UNRESOLVED')
        self.sql(self.finish(),OPERATOR,error='PAYMENT_RELEASE_NOT_DRAINED')
        self.assertEqual(self.status()['admissions'],1)
        self.assertEqual(self.sql(f"SELECT payment_leave('{TICKET}');",RUNTIME),'t')
        self.assertEqual(self.sql(self.finish(),OPERATOR),'released')


if __name__ == '__main__':
    unittest.main(verbosity=2)
