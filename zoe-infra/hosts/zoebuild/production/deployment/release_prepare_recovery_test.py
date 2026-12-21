import hashlib
import io
import json
import os
from pathlib import Path
import shlex
import subprocess
import tempfile
import unittest
from unittest.mock import Mock,patch
import zipfile

import application_update as app
import release_prepare_recovery as recovery


class TransportTest(unittest.TestCase):
    def call(self,raw):
        engine=Mock();engine.ssh.return_value=raw
        command=shlex.join(['sudo','/usr/bin/python3','-I','-B','-c',app.STAGE_BOOTSTRAP,'web','/tmp/zb-update.12345678/package.zip','a'*64,'{}','{}','bind','{}'])
        def dispatch(proxy,*args,**kwargs):return proxy.ssh({},'web',command)
        return recovery.classified_bind(dispatch,engine)
    def test_only_exact_marker_recovers(self):
        with self.assertRaises(recovery.PublicationDrift) as e:self.call(b'AUTO_BIND_RECOVERABLE=ROUTINE_RETAINED_PUBLICATION_DRIFT\r\n')
        self.assertEqual(e.exception.tool,'a'*64)
        self.assertEqual(self.call(b'ROUTINE_BIND_ROLE=PASS web\r\n'),{'ROUTINE_BIND_ROLE':'web'})
        for bad in (b'AUTO_BIND_RECOVERABLE=OTHER\n',b'AUTO_BIND_RECOVERABLE=ROUTINE_RETAINED_PUBLICATION_DRIFT\nROUTINE_BIND_ROLE=PASS web\n',b'AUTO_BIND_RECOVERABLE=ROUTINE_RETAINED_PUBLICATION_DRIFT\n'*2):
            with self.assertRaisesRegex(RuntimeError,'AUTO_RECOVERY_TRANSPORT_MARKER'):self.call(bad)
    def test_ssh_failure_propagates(self):
        engine=Mock();engine.ssh.side_effect=subprocess.CalledProcessError(124,['ssh'])
        command=shlex.join(['sudo','/usr/bin/python3','-I','-B','-c',app.STAGE_BOOTSTRAP,'web','/tmp/zb-update.12345678/package.zip','a'*64,'{}','{}','bind','{}'])
        with self.assertRaises(subprocess.CalledProcessError):recovery.classified_bind(lambda proxy:proxy.ssh({},'web',command),engine)


class RemoteRetireTest(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        self.base=Path(self.temp.name).resolve();self.base.chmod(0o700)
        (self.base/'runs').mkdir(mode=0o700)
        # Real production ownership checks are retained. For this isolated
        # fixture only, substitute the current UID in the root checks.
        source=recovery.REMOTE_RETIRE.replace('s.st_uid==0','s.st_uid==os.getuid()').replace('os.geteuid()==0','os.geteuid()==os.getuid()')
        self.ns={'__name__':'fixture'};exec(compile(source,'retire-fixture','exec'),self.ns)
        import socket
        self.m={'HOSTS':{'web':['web',socket.gethostname()],'infra':['infra',socket.gethostname()]}}
        self.cfg={'release':'a'*40};self.pins={'web':'b'*64,'infra':'c'*64};self.binding={'schema':1,'request':{},'result':{}}
        file=io.BytesIO()
        with zipfile.ZipFile(file,'w') as z:
            z.writestr('hosted-stage-binding.json',json.dumps(self.binding));z.writestr('hosting.tar.gz',b'fixture');z.writestr('application_update_activation.py',b'fixture')
        self.raw=file.getvalue();self.tool=hashlib.sha256(self.raw).hexdigest();self.attempt='d'*32
        digest=self.ns['digest'];mh=digest(self.m)
        self.rid=digest({'kind':'routine-update-v1','manifest_sha256':mh,'release':self.cfg,'prepared':self.pins,'tool_sha256':self.tool})
        self.scope={'schema':1,'run_id':self.rid,'manifest_sha256':mh,'web_plan':self.pins['web'],'infra_plan':self.pins['infra']}
        self.run=self.base/'runs'/self.rid;self.saved=self.base/'superseded-unapproved-routines'/(self.rid+'-'+self.attempt)
    def write(self,p,raw):p.write_bytes(raw);p.chmod(0o600)
    def install(self,role):
        self.run.mkdir(mode=0o700);code=self.run/('routine-code-'+self.tool);code.mkdir(mode=0o700)
        self.write(self.run/'routine.json',json.dumps({'schema':1,'scope':self.scope,'manifest':self.m,'release':self.cfg,'prepared':self.pins,'tool_sha256':self.tool,'role':role,'mutation_authorized':False}).encode())
        self.write(code/'package.zip',self.raw)
        with zipfile.ZipFile(io.BytesIO(self.raw)) as z:
            for n in z.namelist():self.write(code/n,z.read(n))
        return code
    def retire(self,role):return self.ns['retire'](self.base,role,self.m,self.cfg,self.pins,self.tool,self.rid,self.attempt,self.binding)
    def test_absent_web_partial_infra_and_idempotent(self):
        self.assertEqual(self.retire('web'),'absent')
        self.install('infra');self.assertEqual(self.retire('infra'),'archived')
        self.assertFalse(self.run.exists());self.assertTrue(self.saved.is_dir())
        self.assertEqual(self.retire('infra'),'archived')
    def test_missing_infra_fails(self):
        with self.assertRaisesRegex(RuntimeError,'INFRA_BIND_MISSING'):self.retire('infra')
    def test_approval_journal_peer_or_extra_file_never_retired(self):
        self.install('infra')
        for name in ('routine-approval.json','routine-journal.json','coordinator-peer','unexpected'):
            p=self.run/name
            self.write(p,b'{}')
            with self.assertRaisesRegex(RuntimeError,'RUN_NOT_PRISTINE'):self.retire('infra')
            self.assertTrue(self.run.exists());self.assertFalse(self.saved.exists());p.unlink()
    def test_modified_code_never_retired(self):
        code=self.install('infra');self.write(code/'application_update_activation.py',b'tampered')
        with self.assertRaisesRegex(RuntimeError,'PACKAGE_DRIFT'):self.retire('infra')
        self.assertTrue(self.run.exists())
    def test_wrong_host_binding_never_retired(self):
        self.install('web')
        with self.assertRaisesRegex(RuntimeError,'BINDING_IDENTITY'):self.retire('infra')
        self.assertTrue(self.run.exists())


if __name__=='__main__':unittest.main()
