"""Run via test-first-tenant.sh. No Docker daemon or existing database access."""
from datetime import datetime,timedelta,timezone
import json
import os
import runpy
import subprocess
import tempfile
import unittest
from unittest.mock import patch
from pathlib import Path

import mail_first as first
import mail_release as mail


def request():
    return dict(kind='complimentary-mail-workspace-v1',owner=first.OWNER,business=first.BUSINESS,
                project=first.PROJECT,administrator='fixture-admin',outbound=False,paymentGeneration=2,
                expires=(datetime.now(timezone.utc)+timedelta(days=3)).strftime('%Y-%m-%dT%H:%M:%SZ'),
                units={k:100 for k in first.RESOURCES})


@unittest.skipUnless(os.environ.get('ZOEMAIL_FIRST_SOCKET'),'requires disposable first-tenant harness')
class Enrollment(unittest.TestCase):
    def sql(self,sql,fail=False):
        proc=subprocess.run(['psql','-XAtwq','-v','ON_ERROR_STOP=1'],input=sql,text=True,capture_output=True,timeout=20)
        if fail:
            self.assertNotEqual(proc.returncode,0)
        else:
            self.assertEqual(proc.returncode,0,proc.stderr if 'PASSWORD' not in sql else 'credential test failed')
        return proc.stdout.strip()

    def test_first_owner(self):
        sock=Path(os.environ['ZOEMAIL_FIRST_SOCKET'])
        self.assertRegex(str(sock),r'^/tmp/zoemail-first\.[a-zA-Z0-9]{8}$')
        self.assertEqual(os.environ['PGHOST'],str(sock))
        root=Path(__file__).resolve().parents[5]
        policy=runpy.run_path(str(root/'packages/db/scripts/postgres-policy.py'))
        target=policy['load_policy']()['targetMajor']
        self.assertEqual(self.sql(f"""SELECT current_user='fixture' AND current_database()='zoe_fresh_mail_test'
          AND inet_server_addr() IS NULL AND current_setting('server_version_num')::int/10000={target}"""),'t')
        self.assertEqual(Path(self.sql('SHOW data_directory')).resolve(),(sock/'db').resolve())
        cluster=self.sql('SELECT system_identifier FROM pg_control_system()')
        doc=request()
        def apply(mode,deny=False,data=None):
            script=first.sql_request(data or doc,mode,cluster,'fixture','zoe_fresh_mail_test')
            self.sql(policy['render_mail_fixture']('provision',script),deny)
        snapshot=json.loads(self.sql(first.review.DB_SQL))
        checks,_,historic=first.runpy.run_path(str(mail.SQL/'staging-ledger.py'))['canonical']()
        if not any(r['state']=='rolled_back' for r in snapshot['migrations']):
            snapshot['migrations'].append(dict(name=historic,checksum=checks[historic],state='rolled_back'))
        # The real fixture must have the full current migration manifest. The
        # production verifier below remains pinned to the historical V1 PG17
        # release: simulate only that old receipt, never claim PG18 live proof.
        bootstrap=runpy.run_path(str(root/'packages/db/scripts/bootstrap-fresh-database.py'))
        files,names=bootstrap['migrations'](root/'packages/db')
        expected={name:bootstrap['digest'](files[name+'/migration.sql']) for name in names}
        self.assertEqual({r['name']:r['checksum'] for r in snapshot['migrations'] if r['state']=='applied'},expected)
        snapshot.update(system_id=first.platform.SYSTEM,database='zoeskoul',read_only='on')
        with self.assertRaises(RuntimeError):
            first.verify_ledger(snapshot)
        snapshot['migrations']=[r for r in snapshot['migrations'] if r['name'] in checks]
        snapshot['version']=policy['load_policy']()['platform']['activeMajor']*10000+12
        first.verify_ledger(snapshot)
        snapshot['migrations'][0]['checksum']='0'*64
        with self.assertRaisesRegex(RuntimeError,'MAIL_LEDGER'):
            first.verify_ledger(snapshot)
        self.sql(f"""
          INSERT INTO "User"(id,"updatedAt") VALUES ('{first.OWNER}',now()),('fixture-admin',now());
          INSERT INTO "Account"(id,"userId",type,provider,"providerAccountId")
            SELECT id,id,'oidc','keycloak',id FROM "User" WHERE id IN ('fixture-admin','{first.OWNER}');
          INSERT INTO "ZoeBuildGenerationAccountAuthority"("userId",epoch) VALUES ('{first.OWNER}',gen_random_uuid());
          INSERT INTO "CodeProject"(id,"ownerId",title,language,workspace,"updatedAt")
           VALUES ('c','{first.OWNER}','First','typescript','{{}}',now());
          INSERT INTO "BuildProject"(id,"codeProjectId","updatedAt") VALUES ('{first.PROJECT}','c',now());
        """)
        apply('prepare',True)
        self.assertEqual(self.sql('SELECT count(*) FROM "PlatformBusiness"'),'0')
        self.sql("""UPDATE "User" SET roles=ARRAY['admin']::"UserRole"[] WHERE id='fixture-admin';""")
        apply('prepare',True) # no active platform owner
        self.sql("""CREATE ROLE zoe_payment_runtime NOLOGIN;
            SELECT payment_transition('platform',0,'frozen','live');""")
        apply('prepare',True)
        self.sql("SELECT payment_transition('platform',1,'payment','live')")
        apply('prepare',True,dict(doc,paymentGeneration=3))
        apply('prepare')
        apply('prepare')
        apply('prepare',True,dict(doc,units={**doc['units'],'mail_v1_contacts':101}))
        apply('provision')
        apply('provision')
        self.assertEqual(self.sql('SELECT enabled FROM "MailTenant"'),'f')
        verifier=first.platform.scram('a'*64)
        for role in [first.LOGIN,first.EVENTS,first.CONTROL]:
            self.sql(first.attest_password(role,verifier))
            self.sql(first.attest_password(role,verifier))
            self.sql(first.attest_password(role,first.platform.scram('b'*64)),True)
        self.assertEqual(self.sql(f'''SET SESSION AUTHORIZATION {first.CONTROL};
             SELECT system_identifier FROM pg_control_system()'''),cluster)
        self.sql(f'SET SESSION AUTHORIZATION {first.CONTROL}; CREATE ROLE forbidden',True)
        self.sql(f'SET SESSION AUTHORIZATION {first.CONTROL}; SELECT * FROM "User"',True)
        apply('activate')
        apply('activate')
        self.assertEqual(self.sql('SELECT count(*) FROM "PlatformResourceGrant"'),str(len(doc['units'])))
        self.assertEqual(self.sql("""SELECT count(*) FROM "PlatformBusinessAudit" WHERE operation='mail.complimentary'"""),'1')
        self.assertEqual(self.sql(f"""SET SESSION AUTHORIZATION {first.LOGIN};
            SELECT limits->>'mail_v1_mailboxes' FROM mail_context('{first.BUSINESS}','{first.OWNER}')"""),'100')
        self.assertEqual(self.sql('SELECT count(*) FROM "PaymentAdmission"'),'0')
        with patch.object(first.platform,'psql',lambda script,write:self.sql(script)):
            first.verify_runtime()
        self.sql(f'SET SESSION AUTHORIZATION {first.LOGIN}; SELECT * FROM "PlatformResourceGrant"',True)
        self.sql(f'SET SESSION AUTHORIZATION {first.EVENTS}; SELECT * FROM "MailContact"',True)
        self.sql("""UPDATE "CodeProject" SET "ownerId"='fixture-admin' WHERE id='c'""")
        apply('activate',True)
        self.sql(f"""UPDATE "CodeProject" SET "ownerId"='{first.OWNER}' WHERE id='c';
                     UPDATE "PlatformResourceGrant" SET "revokedAt"=now() WHERE resource='mail_v1_contacts'""")
        apply('prepare',True)
        apply('activate',True)
        self.assertEqual(self.sql('SELECT count(*) FROM "PlatformResourceGrant" WHERE "revokedAt" IS NOT NULL'),'1')


class Controller(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root=Path(tmp.name).resolve()
        self.doc=request()
        self.tenant=first.approval(self.doc)
        self.req=first.template()
        self.req.update(approval=self.doc,previous='b'*64,rollbackSource='c'*40)
        for k in ('mail','listmonk','clamd','caddySha256','certificateSha256','releaseSha256'):
            self.req[k]='a'*64

    def test_signed_scope(self):
        for change in (dict(owner='other'),dict(project='other'),dict(administrator=first.OWNER),
                       dict(units={**self.doc['units'],'mail_v1_marketing_sends':1}),dict(outbound=True),
                       dict(paymentGeneration=True),dict(expires='2020-01-01T00:00:00Z')):
            with self.assertRaises(RuntimeError):
                first.approval(dict(self.doc,**change))
        key=self.root/'key'
        signers=self.root/'signers'
        plan=self.root/'request'
        signature=self.root/'request.sig'
        raw=json.dumps(self.req).encode()
        plan.write_bytes(raw)
        def ssh(*args):
            subprocess.run(['ssh-keygen','-q',*args],check=True,capture_output=True,timeout=10)
        ssh('-t','ed25519','-N','','-f',str(key))
        signers.write_text('fixture-admin '+key.with_suffix('.pub').read_text())
        signers.chmod(0o600)
        ssh('-Y','sign','-f',str(key),'-n','zoemail-first',str(plan))
        signature.chmod(0o600)
        self.assertEqual(first.admission(raw,signature,signers),(self.req,self.tenant))
        with self.assertRaises(subprocess.CalledProcessError):
            first.admission(raw+b' ',signature,signers)
        with self.assertRaisesRegex(RuntimeError,'DUPLICATE_SETTING'):
            first.admission(b'{"owner":0,"owner":1}',signature,signers)

    def test_edge(self):
        before=b'zoeskoul.com {\n    respond 200\n}\n'
        after=b'accounts.zoeskoul.com {\n    respond 200\n}\n'
        block=b'mail.zoeskoul.com {\n    tls /origin/mail.pem /origin/mail.key\n    respond 503\n}\n'
        result,cert=first.rewrite_site(before+block+after,self.tenant)
        self.assertEqual(cert,'/origin/mail.pem')
        self.assertTrue(result.startswith(before) and result.endswith(after))
        self.assertEqual(result.count(b'tls /origin/mail.pem /origin/mail.key'),1)
        self.assertEqual(result.count(b'mail.zoeskoul.com {'),1)
        self.assertIn(('redir @firstEntry /t/'+first.KEY+' 303').encode(),result)
        self.assertIn(('reverse_proxy '+first.PREFIX+':3006').encode(),result)
        for path in (b'/api/internal',b'/api/application',b'/api/health',b'/api/events'):
            self.assertNotIn(path,result)
        for bad in (before,block+block,block.replace(b'tls ',b'# tls '),block.replace(b'/origin/',b'/../')):
            with self.assertRaises(RuntimeError):
                first.rewrite_site(bad,self.tenant)

    def test_compose_workspace(self):
        cli=os.environ['ZOEMAIL_COMPOSE']
        with self.assertRaisesRegex(RuntimeError,'MAIL_RELEASE'):
            first.workspace_spec(dict(self.req,previous=self.req['mail']),self.tenant,[cli])
        _,spec=first.workspace_spec(self.req,self.tenant,[cli])
        plan=self.root/'compose.json'
        plan.write_text(json.dumps(spec))
        canonical=json.loads(subprocess.check_output([cli,'--env-file','/dev/null','-f',str(plan),
            'config','--format','json'],timeout=20))
        self.assertEqual(set(canonical['services']),{'zoemail','zoemail-archive','zoemail-projection','clamd','listmonk'})
        self.assertIn('--passive',canonical['services']['listmonk']['command'])
        scanner=canonical['services']['clamd']
        self.assertEqual(scanner['user'],'1000:1000')
        binds=[v for v in scanner['volumes'] if v['target']=='/etc/clamav/clamd.conf']
        self.assertEqual(len(binds),1)
        self.assertEqual(binds[0]['source'],'/etc/zoemail/clamd.conf')
        self.assertIs(binds[0]['read_only'],True)
        for name,svc in canonical['services'].items():
            self.assertNotIn('ports',svc)
            self.assertIn('@sha256:',svc['image'])
            if not name.startswith('zoemail'):
                continue
            env=svc['environment']
            self.assertEqual(env['ZOEMAIL_RUNTIME_LOGIN'],first.LOGIN)
            self.assertEqual(env['ZOEMAIL_WORKSPACE_ENABLED'],str(int(name=='zoemail')))
            for k in ('SEND','TEST_SEND','DELIVERY','CAMPAIGNS','AI','FORMS'):
                self.assertEqual(env['ZOEMAIL_'+k+'_ENABLED'],'0')
            self.assertNotIn('AUTH_SECRET',env)
        self.assertEqual(set(spec['networks']),{'mail_identity','mail_db','list_db','mail_projection','mail_ingress','mail_egress'})
        names='\n'.join(n['name'] for n in spec['networks'].values())
        with patch.object(mail,'run',side_effect=[names,'[{"Internal":false}]']):
            with self.assertRaisesRegex(RuntimeError,'PRIVATE_NETWORK_DRIFT'):
                first.attach_networks(spec)

    def test_routing(self):
        key='d'*64
        base=dict(first.CENTRAL,NODE_ENV='production',ZOESKOUL_TRUSTED_BROWSER_ORIGINS='https://zoeskoul.com')
        for name in first.PEERS:
            env=first.routing(name,base,key)
            self.assertEqual(first.routing(name,{**base,**env},key),env)
            if name==first.services.WEB:
                self.assertEqual(json.loads(env['ZOEMAIL_WORKSPACE_ROUTES']),
                                 [dict(route=first.KEY,projects=[first.PROJECT],secret=key)])
            else:
                self.assertNotIn(key,json.dumps(env))
        with self.assertRaisesRegex(RuntimeError,'EXISTING_MAIL_DELEGATION'):
            first.routing(first.services.WEB,dict(base,ZOEMAIL_WORKSPACE_ROUTES='[]'),key)
        with self.assertRaisesRegex(RuntimeError,'CENTRAL_ORIGIN_DRIFT'):
            first.routing(first.services.ACCOUNTS,dict(base,ZOESKOUL_ACCOUNTS_ORIGIN='https://untrusted.invalid'),key)

    def test_immutable_file(self):
        path=self.root/'account'
        first.save_once(path,b'fixture',os.geteuid())
        first.save_once(path,b'fixture',os.geteuid())
        self.assertEqual(path.stat().st_mode & 0o777,0o600)
        with self.assertRaisesRegex(RuntimeError,'FIRST_FILE_DRIFT'):
            first.save_once(path,b'other',os.geteuid())
        self.assertEqual(path.read_bytes(),b'fixture')


    def test_peer_overlay(self):
        name=first.services.WEB
        settings=self.req['services'][name]
        ref=settings['image'].replace('<installed SHA256>','f'*64)
        env=self.root/'settings.env'
        env.write_text('NODE_ENV=production\nZOESKOUL_ACCOUNTS_CENTRAL_PROD=true\nUNCHANGED=fixture\n')
        env.chmod(0o600)
        compose=self.root/'compose.json'
        compose.write_text(json.dumps(dict(services=dict(web=dict(image=ref,networks=['web'],env_file=[str(env)])),
                                          networks=dict(web=dict(external=True,name='web')))))
        settings=dict(image=ref,envFiles=[str(env)])
        args=[os.environ['ZOEMAIL_COMPOSE'],'--project-name','fixture','--project-directory',str(self.root),
              '-f',str(compose),'--env-file',str(env),'--profile','*']
        def config_hash(cmd):
            return mail.run(cmd+['config','--hash','web']).split()[1]
        labels={'com.docker.compose.'+k:v for k,v in {
            'project':'fixture','service':'web','project.working_dir':str(self.root),
            'project.config_files':str(compose),'project.environment_file':str(env),
            'config-hash':config_hash(args)}.items()}
        row=dict(Image='image',Id='first',State=dict(Running=True,Restarting=False,OOMKilled=False),
                 Config=dict(Labels=labels,Env=env.read_text().splitlines()),NetworkSettings=dict(Networks={'web':{}}))
        original=mail.run
        launches=[]
        def run(cmd):
            if cmd[:len(first.D)]==first.D:
                self.assertIn('image',cmd)
                return 'image'
            self.assertEqual(cmd[0],args[0])
            if 'up' not in cmd:
                return original(cmd)
            self.assertEqual(cmd[-1],'web')
            self.assertIn('--no-deps',cmd)
            self.assertEqual(cmd[cmd.index('--pull')+1],'never')
            launches.append(cmd)
            overlay=cmd[cmd.index('up')-1]
            labels['com.docker.compose.project.config_files']+=','+overlay
            labels['com.docker.compose.config-hash']=config_hash(cmd[:cmd.index('up')])
            values=json.loads(Path(overlay).read_text())['services']['web']['environment']
            row['Config']['Env']=[k+'='+v for k,v in {**first.review.env_map(row),**values}.items()]
            row['NetworkSettings']['Networks'][first.PREFIX+'-mail_ingress']={}
        save=first.save_once
        with patch.object(first,'inspect',return_value=row),patch.object(mail,'run',side_effect=run), \
             patch.object(first.current.ops,'compose_command',return_value=args[:7]), \
             patch.object(first,'save_once',lambda path,data:save(path,data,os.geteuid())):
            for replay in (False,True):
                apply,prior,installed=first.peer_plan(name,settings,'d'*64,self.root)
                self.assertEqual(installed,replay)
                self.assertEqual(prior['UNCHANGED'],'fixture')
                apply()
            self.assertEqual(len(launches),1)
            labels['com.docker.compose.config-hash']='changed'
            with self.assertRaisesRegex(RuntimeError,'PEER_COMPOSE_DRIFT'):
                first.peer_plan(name,settings,'d'*64,self.root)


    def test_operator_resume(self):
        # Exercise the real journal, release retention and Compose plan.
        # Replace host I/O with isolated observations. Never invoke Docker.
        from contextlib import ExitStack,redirect_stdout
        import io
        from unittest.mock import Mock

        _,spec=first.workspace_spec(self.req,self.tenant,[os.environ['ZOEMAIL_COMPOSE']])
        names={first.PREFIX+'-'+n+'-1':s for n,s in spec['services'].items()}
        enabled=False
        started=set()
        installed=set()
        events=[]
        site=Mock()
        def docker(cmd):
            if 'image' in cmd:
                if 'RepoDigests' in cmd[-2]:
                    return json.dumps([cmd[-1]])
                return self.req['rollbackSource'] if cmd[-1].endswith(self.req['previous']) else first.BASELINE
            if 'ps' in cmd:
                return '\n'.join(started)
            self.assertIn('up',cmd)
            self.assertIn('--no-build',cmd)
            self.assertIn('never',cmd)
            for n in cmd[cmd.index('180')+1:]:
                started.add(first.PREFIX+'-'+n+'-1')
            return ''
        def inspect(name):
            self.assertIn(name,started)
            s=names[name]
            env=s.get('environment',{})
            nets={spec['networks'][n]['name']:{} for n in s.get('networks',{})}
            return dict(Config=dict(Env=[k+'='+v for k,v in env.items()],Image=s['image']),
                        State=dict(Running=True,Restarting=False,OOMKilled=False),
                        HostConfig=dict(NetworkMode=s.get('network_mode')),
                        NetworkSettings=dict(Networks=nets or {'none':{}}))
        def database(sql,write):
            nonlocal enabled
            mode=sql.splitlines()[0].split()[-1].strip("'")
            self.assertIn(mode,('prepare','provision','activate'))
            events.append(mode)
            if mode=='activate':
                enabled=True
        def peer(name,*_):
            values=dict(ZOESKOUL_BUILD_HANDOFF_REDIS_URL='fixture',PAYMENT_PLATFORM_GENERATION='2',
                        ZOESKOUL_BUILD_HANDOFF_SECRET='f'*64,ZOEMAIL_PRODUCTION_ENABLED='1' if name in installed else '0')
            return lambda:installed.add(name),values,name in installed
        def engine(*a,**kw):
            started.add(first.PREFIX+'-listmonk-1')
        def backup(_):
            path=self.root/('backup-'+str(len(events)))
            path.mkdir()
            (path/'manifest.json').write_text('[]')
            events.append('backup')
            return str(path)
        def run():
            first.run_first(self.req,self.tenant,self.root,'rev','plan')
        save=first.save_once
        compose=mail.compose
        with ExitStack() as stack:
            replace=lambda obj,key,**kw:stack.enter_context(patch.object(obj,key,**kw))
            stack.enter_context(redirect_stdout(io.StringIO()))
            replace(first,'MailSite',return_value=site)
            replace(first,'inspect',side_effect=inspect)
            replace(first,'peer_plan',side_effect=peer)
            replace(first,'verify_ledger')
            replace(first,'validate_target',side_effect=lambda *_:dict(enabled=enabled))
            replace(first.review,'sql')
            replace(first.platform,'psql',side_effect=database)
            replace(first,'verify_runtime')
            replace(first,'save_once',side_effect=lambda path,data:save(path,data,os.geteuid()))
            replace(first.checks,'backup',side_effect=backup)
            replace(first.deploy,'verify_backup')
            for name in ('credentials','configure_logins','attach_networks'):
                replace(first,name)
            replace(mail,'compose',side_effect=lambda m,t,_:compose(m,t,[os.environ['ZOEMAIL_COMPOSE']]))
            replace(mail,'run',side_effect=docker)
            replace(mail,'preflight')
            replace(mail,'engine',side_effect=engine)
            site.activate.side_effect=[RuntimeError('reload interrupted'),None,None]
            site.state.return_value=('after','after')
            with self.assertRaisesRegex(RuntimeError,'reload interrupted'):
                run()
            self.assertEqual(first.deploy.read(self.root/'state.json')['status'],'blocked')
            self.assertFalse((self.root/'retained.json').exists())
            keys=(self.root/'keys.json').read_bytes()
            run()
            receipt=first.deploy.read(self.root/'state.json')
            self.assertEqual(receipt['status'],'complete')
            self.assertEqual(len(receipt['backups']),2)
            self.assertEqual(set(first.PEERS),installed)
            self.assertIsNone(first.deploy.read(self.root/'retained.json')['previous'])
            run()
            self.assertEqual(keys,(self.root/'keys.json').read_bytes())
            self.assertEqual(events,['backup','prepare','provision','activate']*2+['prepare'])
            (Path(receipt['backups'][0])/'manifest.json').write_text('changed')
            with self.assertRaisesRegex(RuntimeError,'BACKUP_MANIFEST_DRIFT'):
                run()

    def test_recovery(self):
        state=self.root/'state.json'
        def retry():
            first.run_first(self.req,self.tenant,self.root,'rev','digest')
        first.deploy.atomic(state,dict(plan='other',revision='rev'))
        with self.assertRaisesRegex(RuntimeError,'FIRST_REPLAY_CONFLICT'):
            retry()
        with patch.object(first.review,'sql'),patch.object(first,'verify_ledger'), \
             patch.object(first,'validate_target',return_value=dict(enabled=False)) as check, \
             patch.object(first,'MailSite',side_effect=AssertionError('should not reach edge')):
            first.deploy.atomic(state,dict(plan='digest',revision='rev',status='blocked',phases={},enabled=True))
            with self.assertRaisesRegex(RuntimeError,'TENANT_REVOKED'):
                retry()
            check.assert_called_once_with(self.doc,True)
            check.return_value=dict(enabled=True)
            first.deploy.atomic(state,dict(plan='digest',revision='rev',status='blocked',phases={},backups=['prior']))
            with self.assertRaisesRegex(RuntimeError,'UNEXPECTED_ACTIVATION'):
                retry()


if __name__=='__main__':
    unittest.main()
