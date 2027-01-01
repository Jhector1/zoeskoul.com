import copy
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock

import platform_schema as s

ROOT=Path(__file__).resolve().parents[5]


class SchemaTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.source=s.inventory(ROOT)

    def setUp(self):
        self.events=[]
        self.records=[]
        self.fence=Mock()
        self.credential='postgresql://zoeskoul_migrate:fixture@zoeskoul-postgres17:5432/zoeskoul'
        self.db=SimpleNamespace(image=s.IMAGE,inventory=self.source,urls={s.authority.LOGIN_ROLE:self.credential},
                                verify_source=Mock(),ip='172.19.0.2',node=Mock(side_effect=self.login))
        self.command=Mock(side_effect=self.apply)
        self.psql=Mock(side_effect=self.grant)
        self.live=self.ledger(False)
        self.roles=[self.role(r,False) for r in ('zoeai_runtime','zoestorage_runtime')]
        self.query=Mock(side_effect=lambda q: copy.deepcopy(self.roles if q==s.ROLE_SQL else self.live))
        self.secrets={r:format(i+1,'064x') for i,r in enumerate(s.ROLES)}

    def ledger(self, applied):
        return dict(system_id=s.database.SYSTEM,database='zoeskoul',version=170012,replica=False,read_only='on',
                    migrations=[dict(name=n,checksum=h,state='applied') for n,h in self.source.items() if applied or n<s.FIRST])

    @staticmethod
    def role(name,login):
        return dict(name=name,login=login,restricted=True,membership=False,schema_create=False)

    def record(self,event,data):
        self.events.append(event);self.records.append(data)

    def apply(self,cmd,data,timeout):
        self.assertIn('platform-schema-intent',self.events)
        self.assertEqual(data,self.credential.encode()+b'\n')
        self.assertNotIn(self.credential,' '.join(cmd))
        self.assertIn(s.IMAGE,cmd);self.assertIn('never',cmd)
        self.assertIn('prisma migrate deploy',' '.join(cmd));self.assertEqual(timeout,600)
        self.live=self.ledger(True)
        return b''

    def grant(self,sql,write=False):
        self.assertTrue(write);self.assertIn('platform-grants-intent',self.events)
        self.assertEqual(sql.count('BEGIN;'),1);self.assertEqual(sql.count('COMMIT;'),1)
        self.assertEqual(sql.count('SCRAM-SHA-256$'),4)
        for role,pw in self.secrets.items():
            self.assertNotIn(pw,sql);self.assertIn('ALTER ROLE '+role+' LOGIN',sql)
        self.roles=[self.role(r,True) for r in s.ROLES]

    def login(self,script,data):
        role=data[0].split('://',1)[1].split(':',1)[0]
        self.assertEqual(data[0],f'postgresql://{role}:{self.secrets[role]}@zoeskoul-postgres17:5432/zoeskoul')
        return [dict(actor=role,login=role,db='zoeskoul',ip=self.db.ip,primary_db=True,major=17)]

    def migrate(self):
        s.migrate(ROOT,self.db,assert_fenced=self.fence,record=self.record,events=self.events,
                  query=self.query,command=self.command)

    def provision(self):
        s.provision(ROOT,self.db,assert_fenced=self.fence,record=self.record,events=self.events,
                    query=self.query,psql=self.psql,read_passwords=lambda:self.secrets)

    def test_exact_203_to_224_and_grants(self):
        self.assertEqual(len(self.live['migrations']),203)
        self.migrate();self.provision()
        self.assertEqual(self.events,['platform-schema-intent','platform-schema-applied','platform-grants-intent','platform-grants-applied'])
        self.assertEqual(self.command.call_count,1);self.assertEqual(self.psql.call_count,1)
        self.assertEqual(self.db.node.call_count,4)
        self.assertNotIn(self.credential,str(self.records))
        self.migrate();self.provision()
        self.assertEqual(self.command.call_count,1);self.assertEqual(self.psql.call_count,1)
        self.assertEqual(len(self.events),4)

    def test_fence_failure_prevents_dispatch(self):
        self.fence.side_effect=RuntimeError('fixture fence closed incorrectly')
        with self.assertRaisesRegex(RuntimeError,'fixture fence'):self.migrate()
        self.command.assert_not_called();self.assertEqual(self.events,[])

    def test_source_and_ledger_drift_block(self):
        self.db.image='wrong'
        with self.assertRaisesRegex(RuntimeError,'CANDIDATE_IMAGE_DRIFT'):self.migrate()
        self.db.image=s.IMAGE
        self.live['migrations'][0]['checksum']='0'*64
        with self.assertRaisesRegex(RuntimeError,'LEDGER_DRIFT'):self.migrate()
        self.command.assert_not_called()

    def test_partial_migration_and_unfinished_block(self):
        self.live['migrations'].append(dict(name=s.FIRST,checksum=self.source[s.FIRST],state='applied'))
        with self.assertRaisesRegex(RuntimeError,'PARTIAL_MIGRATION'):self.migrate()
        self.live['migrations'][-1]['state']='unfinished'
        with self.assertRaisesRegex(RuntimeError,'LEDGER_DRIFT'):self.migrate()
        self.command.assert_not_called()

    def test_lost_migration_reply_never_replays(self):
        self.command.side_effect=TimeoutError('fixture')
        with self.assertRaisesRegex(RuntimeError,'PRISMA_FAILED'):self.migrate()
        with self.assertRaisesRegex(RuntimeError,'DISPATCHED_FORWARD'):self.migrate()
        self.assertEqual(self.command.call_count,1)
        self.live=self.ledger(True);self.migrate()
        self.assertEqual(self.events,['platform-schema-intent','platform-schema-applied'])

    def test_unexpected_fully_applied_denied(self):
        self.live=self.ledger(True)
        with self.assertRaisesRegex(RuntimeError,'UNEXPECTED_APPLIED'):self.migrate()
        self.command.assert_not_called()

    def test_grants_before_migration_denied(self):
        with self.assertRaisesRegex(RuntimeError,'SCHEMA_NOT_APPLIED'):self.provision()
        self.psql.assert_not_called()

    def test_role_privilege_drift_denied(self):
        self.migrate();self.roles[0]['membership']=True
        with self.assertRaisesRegex(RuntimeError,'ROLE_PRIVILEGE_DRIFT'):self.provision()
        self.psql.assert_not_called()

    def test_grant_lost_reply_reconcile_only(self):
        self.migrate()
        self.psql.side_effect=TimeoutError('fixture')
        with self.assertRaisesRegex(RuntimeError,'GRANTS_FAILED'):self.provision()
        with self.assertRaisesRegex(RuntimeError,'GRANTS_DISPATCHED'):self.provision()
        self.assertEqual(self.psql.call_count,1)
        self.roles=[self.role(r,True) for r in s.ROLES];self.provision()
        self.assertEqual(self.events[-1],'platform-grants-applied')

    def test_bad_runtime_login_blocks_completion(self):
        self.migrate();self.db.node.side_effect=None;self.db.node.return_value=[]
        with self.assertRaisesRegex(RuntimeError,'RUNTIME_LOGIN_FAILED'):self.provision()
        self.assertNotIn('platform-grants-applied',self.events)

    def test_duplicate_passwords_denied(self):
        self.migrate();self.secrets[s.ROLES[1]]=self.secrets[s.ROLES[0]]
        with self.assertRaisesRegex(RuntimeError,'PASSWORD_FORMAT'):self.provision()
        self.psql.assert_not_called()


if __name__=='__main__':unittest.main()
