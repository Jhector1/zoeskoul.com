"""First enrollment preparation only. All host/Docker/PG observations are synthetic."""
from contextlib import ExitStack, redirect_stdout
from datetime import datetime, timedelta, timezone
from io import StringIO
import json
from copy import deepcopy
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import mail_current as current
import mail_first as first
import mail_release as mail
from coordinated_journal import digest


class CurrentRelease(unittest.TestCase):
    def setUp(self):
        stack=ExitStack()
        self.addCleanup(stack.close)
        self.root=Path(stack.enter_context(tempfile.TemporaryDirectory())).resolve()
        self.roll=self.root/'zoemail-peer-wpv63pt4'
        self.roll.mkdir(mode=0o700)
        (self.roll/'intent.json').write_text(json.dumps(dict(revision=first.BASELINE)))
        (self.roll/'complete').touch()
        self.history=self.root/'historical.json'
        self.output=self.root/'first.json'
        self.host='synthetic-web'
        self.historical=dict(schema=1,SHA='9'*40,PLATFORM_SYSTEM_ID=first.platform.SYSTEM,
            HOSTS=dict(web=['127.0.0.1',self.host],infra=['127.0.0.2','synthetic-infra']),
            IMAGES={k:'ghcr.io/jhector1/zoeskoul-'+k+'@sha256:'+'0'*64 for k in ('app','signer','runtime','runner')},
            BUNDLE_SHA='8'*64,LIVE_CATALOG_REVISION='3'*64,CONFIGS=dict(web={},infra={}))
        self.history.write_text(json.dumps(self.historical))
        self.history.chmod(0o600)
        self.edge=self.root/'Caddyfile'
        self.edge.write_text('fixture')
        self.images={}
        self.containers={}
        self.configs={}
        self.hashes={}
        self.env=self.root/'fixture.env'
        self.env.write_text('DUMMY=not-exported\n')
        self.env.chmod(0o600)
        self.base=self.root/'base.json'
        self.base.write_text('{}')
        svc=first.services
        for n,name in enumerate((*first.PEERS,svc.SOCIAL,svc.AUTH,svc.WORKER)):
            service='svc'+str(n)
            ref='ghcr.io/jhector1/zoeskoul-'+current.REPOS[name]+'@sha256:'+digest(current.REPOS[name])
            overlay=self.roll/(name+'.json')
            overlay.write_text(json.dumps({'services':{service:dict(image=ref)}}))
            (self.roll/(name+'.complete')).touch()
            self.configs[service]=dict(image=ref,environment={'DUMMY':'not-exported'})
            self.hashes[service]=digest(service)
            labels={'com.docker.compose.'+k:v for k,v in {
                'project':'prod','service':service,'project.working_dir':str(self.root),
                'project.config_files':str(self.base)+','+str(overlay),
                'project.environment_file':str(self.env),'config-hash':self.hashes[service]}.items()}
            self.containers[name]=dict(Id=digest(name),Name='/'+name,Image=self.add_image(ref,first.BASELINE),
                 State=dict(Running=True,Restarting=False,OOMKilled=False),Config=dict(Labels=labels,Image=ref))
        for repo,rev in [(current.MAIL_REPO,first.BASELINE),(current.MAIL_REPO,'7'*40),
                         ('clamav/clamav',None),('listmonk/listmonk',None)]:
            self.add_image(repo+'@sha256:'+digest(str(rev)+repo),rev)
        checksums,_,historic=first.runpy.run_path(str(mail.SQL/'staging-ledger.py'))['canonical']()
        self.db=dict(system_id=first.platform.SYSTEM,database='zoeskoul',version=170012,read_only='on',replica=False,
                     migrations=[dict(name=n,checksum=c,state='applied') for n,c in checksums.items()]+[
                        dict(name=historic,checksum=checksums[historic],state='rolled_back')])
        self.prior=deepcopy(self.configs)
        for service in self.prior.values():
            service['image']='old-image'
        self.authority=dict(payment=True,tls=True)
        self.replace=lambda obj,key,*a,**kw:stack.enter_context(patch.object(obj,key,*a,**kw))
        self.replace(current,'ROLLOUT',self.roll)
        self.replace(first.deploy,'BASE',self.root)
        gate=unittest.mock.Mock();gate.engine.pending_release_admission.return_value=None
        self.replace(first.checks,'host_housekeeper',return_value=gate)
        self.replace(first,'EDGE_PATH',self.edge)
        self.replace(first.socket,'gethostname',return_value=self.host)
        self.replace(first,'inspect',side_effect=self.containers.__getitem__)
        self.replace(first.review,'sql',side_effect=lambda q:self.db if q==first.review.DB_SQL else self.authority)
        self.replace(first.checks,'configure')
        self.replace(mail,'run',side_effect=self.docker)
        self.replace(mail,'PRIVATE',self.root)
        self.raw=self.history.read_bytes()

    def add_image(self,ref,revision):
        self.images[ref]=dict(Id='sha256:'+digest(ref),RepoDigests=[ref],Os='linux',Architecture='amd64',
                              Config=dict(Labels={current.REVISION:revision}))
        return self.images[ref]['Id']

    def docker(self,cmd):
        if cmd[0]=='git':
            if 'branch' in cmd:
                return 'main'
            return '6'*40 if 'rev-parse' in cmd else ''
        self.assertEqual(cmd[:len(first.D)],first.D)
        args=cmd[len(first.D):]
        if args[:2]==['compose','version']:
            return '5.5.0'
        if args[:2]==['image','ls']:
            return '\n'.join(self.images)
        if args[:2]==['image','inspect']:
            return json.dumps([self.images[args[-1]]])
        if args[0]=='ps':
            return '\n'.join(n+'\t'+r['Config']['Labels']['com.docker.compose.project.config_files']
                             for n,r in self.containers.items())
        self.assertEqual(args[0],'compose')
        self.assertIn('config',args)
        if '--hash' in args:
            return args[-1]+' '+self.hashes[args[-1]]
        last=[args[i+1] for i,flag in enumerate(args) if flag=='-f'][-1]
        return json.dumps(dict(services=self.configs if Path(last).parent==self.roll else self.prior))

    def long_history(self):
        paths=[]
        for name,row in self.containers.items():
            labels=row['Config']['Labels']
            key='com.docker.compose.project.config_files'
            base,overlay=labels[key].split(',')
            history=[]
            for i in range(50):
                folder=self.root/'direct-rollouts'/('fast-'+digest(i)[:9]+'-'+digest(name+str(i))[:8])
                folder.mkdir(parents=True)
                path=folder/(name+'.json')
                service=labels['com.docker.compose.service']
                ref=row['Config']['Image'].split('@')[0]+'@sha256:'+digest(i)
                path.write_text(json.dumps(dict(services={service:dict(image=ref,pull_policy='never')})))
                history.append(str(path))
            labels[key]=','.join([base,*history,overlay])
            paths.extend(history)
        # Match the reported input file sizes without relying on host data. The
        # request measurement below uses the actual generated paths, not padding.
        inputs=self.root/'inputs.json'
        inputs.write_bytes(json.dumps(self.containers).encode().ljust(107519))
        self.assertEqual(inputs.stat().st_size,107519)
        self.containers.update(json.loads(inputs.read_bytes()))
        self.raw=self.raw.ljust(8688)
        self.history.write_bytes(self.raw)
        self.assertEqual(self.history.stat().st_size,8688)
        return paths

    def request(self):
        req=first.template()
        req.update(releaseSha256=first.deploy.sha(self.raw),**current.installed_images(first.BASELINE,{}))
        req['approval'].update(administrator=first.ADMIN,paymentGeneration=2,units=first.LIMITS,
            expires=(datetime.now(timezone.utc)+timedelta(days=365)).strftime('%Y-%m-%dT%H:%M:%SZ'))
        return first.check_release(req,self.history,preparing=True)[1]

    def test_images_compose_and_scope(self):
        req=self.request()
        rev,verified=first.check_release(req,self.history)
        self.assertEqual(len(verified['currentRelease']['containers']),6)
        self.assertEqual(rev,'6'*40)
        self.assertEqual(first.check_release(verified,self.history),(rev,verified))
        self.assertEqual(self.history.read_bytes(),self.raw)
        name=first.services.WORKER
        row=self.containers[name]
        ref=row['Config']['Image']
        for obj,key,value in [(row,'Image','sha256:'+'0'*64),
                              (self.images[ref]['Config']['Labels'],current.REVISION,'3'*40),
                              (row['State'],'Running',False),
                              (self.hashes,'svc5','a'*64),
                              (self.configs['svc5'],'image','bad'),
                              (self.prior['svc5'],'command',['unexpected']),
                              (self.db,'system_id','wrong'),(self.db,'version',170011),
                              (self.authority,'payment',False),(self.authority,'tls',False)]:
            with self.subTest(key=key),patch.dict(obj,{key:value}),self.assertRaises(RuntimeError):
                first.check_release(req,self.history)
        self.env.write_text('DUMMY=drift')
        with self.assertRaisesRegex(RuntimeError,'CURRENT_RELEASE_DRIFT'):
            first.check_release(req,self.history)
        del self.containers[name]
        with self.assertRaisesRegex(RuntimeError,'CURRENT_ROLLOUT_SCOPE'):
            first.check_release(req,self.history)

    def test_exact_rollout_files(self):
        expected={'zoeskoul-accounts','zoebuild-web-zoebuild-private-authority-1',
                  'zoebuild-web-zoebuild-generation-worker-1','zoebuild-web-zoebuild-1',
                  'zoeskoul-web','zoeskoul-social-challenge-scheduler'}
        req=self.request()
        _,verified=first.check_release(req,self.history)
        self.assertEqual(set(verified['currentRelease']['containers']),expected)
        files={'intent.json','complete'}|{n+suffix for n in expected for suffix in ('.json','.complete')}
        self.assertEqual({Path(p).name for p in verified['currentRelease']['files'] if Path(p).parent==self.roll},files)
        for filename in sorted(files):
            with self.subTest(filename=filename):
                path=self.roll/filename
                held=self.root/'held'
                path.rename(held)
                with self.assertRaisesRegex(RuntimeError,'CURRENT_(COMPLETION_SET|RECEIPT_MISSING)'):
                    first.check_release(req,self.history)
                held.rename(path)
        receipt=self.roll/'zoeskoul-accounts.complete'
        receipt.write_text('changed')
        with self.assertRaisesRegex(RuntimeError,'CURRENT_RELEASE_DRIFT'):
            first.check_release(req,self.history)
        receipt.unlink()
        receipt.symlink_to(self.roll/'complete')
        with self.assertRaisesRegex(RuntimeError,'CURRENT_RECEIPT_MISSING'):
            self.request()

    def test_completion_changed_during_inspection(self):
        def changed(name):
            (self.roll/'complete').write_text('changed mid-check')
            return self.containers[name]
        with patch.object(first,'inspect',side_effect=changed):
            with self.assertRaisesRegex(RuntimeError,'CURRENT_RECEIPT_CHANGED'):
                self.request()

    def test_wrong_rollout_or_overlay(self):
        intent=self.roll/'intent.json'
        intent.write_text(json.dumps(dict(revision='2'*40)))
        with self.assertRaisesRegex(RuntimeError,'CURRENT_INTENT_REVISION'):
            self.request()
        intent.write_text(json.dumps(dict(revision=first.BASELINE)))
        other=self.containers.pop(first.services.SOCIAL)
        self.containers[first.services.PAYMENT]=other
        with self.assertRaisesRegex(RuntimeError,'CURRENT_ROLLOUT_SCOPE'):
            self.request()
        self.containers[first.services.SOCIAL]=self.containers.pop(first.services.PAYMENT)
        labels=other['Config']['Labels']
        key='com.docker.compose.project.config_files'
        with patch.dict(labels,{key:str(self.base)+','+str(self.roll/'zoeskoul-web.json')}):
            with self.assertRaisesRegex(RuntimeError,'CURRENT_ROLLOUT_INPUT'):
                self.request()
        (self.roll/'zoeskoul-web.json').write_text(json.dumps(dict(services=dict(other={}))))
        with self.assertRaisesRegex(RuntimeError,'CURRENT_OVERLAY_SERVICE'):
            self.request()

    def test_unsigned_command_and_signature(self):
        paths=self.long_history()
        def edge(tenant,req,directory):
            self.assertIsNone(directory)
            req.update(caddySha256='e'*64,certificateSha256='f'*64)
            return unittest.mock.Mock()
        uid=os.geteuid()
        save=first.save_once
        self.replace(first,'save_once',lambda path,data:save(path,data,uid))
        self.replace(first,'validate_target')
        self.replace(first,'MailSite',side_effect=edge)
        self.replace(first,'workspace_spec')
        self.replace(first,'run_first',side_effect=AssertionError('activation forbidden'))
        self.replace(mail,'protected')  # fixture has no R2 credentials
        output=StringIO()
        with patch.object(first.os,'geteuid',side_effect=[0]+[uid]*100),redirect_stdout(output):
            first.main(['--prepare','--release',str(self.history)])
        self.assertFalse(Path(str(self.output)+'.sig').exists())
        self.assertEqual(self.output.stat().st_mode & 0o777,0o600)
        raw=first.read_request(self.output)
        self.assertIn('REQUEST_BYTES='+str(len(raw)),output.getvalue().splitlines())
        self.assertNotIn(b'not-exported',raw)
        self.assertNotIn(b'<',raw)
        req=json.loads(raw)
        self.assertEqual(first.request_bytes(dict(reversed(list(req.items())))),raw)
        self.assertEqual(raw,json.dumps(req,sort_keys=True,separators=(',',':')).encode()+b'\n')
        self.assertNotIn(b'direct-rollouts',raw)
        self.assertLess(len(raw),first.MAX_REQUEST_BYTES)
        doc=req['approval']
        self.assertEqual(doc['administrator'],'cmm1lyxhq000004l5b2usfqs0')
        self.assertEqual(doc['units'],dict(mail_v1_storage_bytes=5000000000,mail_v1_mailboxes=5,
            mail_v1_contacts=5000,mail_v1_subscribers=5000,mail_v1_audiences=5))
        self.assertFalse(doc['outbound'])
        delta=datetime.strptime(doc['expires'],'%Y-%m-%dT%H:%M:%SZ').replace(tzinfo=timezone.utc)-datetime.now(timezone.utc)
        self.assertLess(abs(delta.total_seconds()-365*86400),10)
        self.assertEqual(self.history.read_bytes(),self.raw)
        # Only an independent administrator signature on the final bytes works.
        signer=self.root/'synthetic-key'
        allowed=self.root/'administrator_signers'
        signature=Path(str(self.output)+'.sig')
        def ssh(*args):
            subprocess.run(['ssh-keygen','-q',*args],check=True,capture_output=True,timeout=10)
        ssh('-t','ed25519','-N','','-f',str(signer))
        allowed.write_text(first.ADMIN+' '+signer.with_suffix('.pub').read_text())
        allowed.chmod(0o600)
        with self.assertRaises(FileNotFoundError):
            first.admission(raw,signature,allowed)
        ssh('-Y','sign','-f',str(signer),'-n','zoemail-first',str(self.output))
        signature.chmod(0o600)
        signed,_=first.admission(raw,signature,allowed)
        self.assertEqual(signed,req)
        _,verified=first.check_release(signed,self.history)
        self.assertEqual(signed,req)
        # Stop at the executor boundary. Only the original bytes may authorize
        # the expanded recovery record.
        request_hash=first.deploy.sha(raw)
        with patch.object(first,'run_first') as executor,patch.object(first,'PRIVATE',self.root/'private'), \
             patch.object(first.os,'geteuid',side_effect=[0]+[uid]*100):
            first.main([str(self.output),'--release',str(self.history),'--approve',request_hash,
                        '--confirm-maintenance','--accept-no-auto-rollback'])
            executor.assert_called_once_with(verified,first.approval(doc),self.root/'mail'/first.KEY,'6'*40,request_hash)
        binding=verified['currentRelease']
        self.assertEqual(req['currentRelease']['filesSha256'],digest(binding['files']))
        self.assertEqual(req['currentRelease']['containersSha256'],digest(binding['containers']))
        self.assertTrue(set(paths)<=binding['files'].keys())
        self.assertTrue(all(len(v['compose_files'])==52 for v in binding['containers'].values()))
        old=len((json.dumps(verified,indent=2,sort_keys=True)+'\n').encode())
        compact=lambda value:len(json.dumps(value,sort_keys=True,separators=(',',':')).encode())
        self.assertGreater(compact(verified),first.MAX_REQUEST_BYTES)
        print(f"OVERLAYS={len(paths)} PREVIOUS_BYTES={old} INLINE_COMPACT_BYTES={compact(verified)} "
              f"CONTAINERS_BYTES={compact(binding['containers'])} FILES_BYTES={compact(binding['files'])} "
              f"REQUEST_BYTES={len(raw)} LIMIT={first.MAX_REQUEST_BYTES}")
        # Neither a reordered history nor a content change may be hidden by an
        # unchanged final Compose hash and unchanged image.
        labels=self.containers[first.services.WEB]['Config']['Labels']
        key='com.docker.compose.project.config_files'
        files=labels[key].split(',')
        files[1],files[2]=files[2],files[1]
        with patch.dict(labels,{key:','.join(files)}),self.assertRaisesRegex(RuntimeError,'CURRENT_RELEASE_DRIFT'):
            first.check_release(signed,self.history)
        Path(paths[-1]).write_text('{}')
        with self.assertRaisesRegex(RuntimeError,'CURRENT_RELEASE_DRIFT'):
            first.check_release(signed,self.history)
        with self.assertRaises(subprocess.CalledProcessError):
            first.admission(raw+b' ',signature,allowed)
        with self.assertRaisesRegex(RuntimeError,'APPROVED_ALLOCATION'):
            first.admission(raw.replace(b'5000000000',b'5000000001'),signature,allowed)

    def test_request_size_limit(self):
        limit=first.MAX_REQUEST_BYTES
        req={'text':''}
        req['text']='x'*(limit-len(first.request_bytes(req)))
        raw=first.request_bytes(req)
        self.assertEqual(len(raw),limit)
        self.output.write_bytes(raw)
        self.output.chmod(0o600)
        self.assertEqual(first.read_request(self.output),raw)
        req['text']+='x'
        self.output.write_bytes(raw+b' ')
        with self.assertRaisesRegex(RuntimeError,'REQUEST_SIZE'):
            first.request_bytes(req)
        with self.assertRaisesRegex(RuntimeError,'REQUEST_SIZE'):
            first.read_request(self.output)
        with self.assertRaisesRegex(RuntimeError,'REQUEST_SIZE'):
            first.admission(raw+b' ',None,None)

    def test_recovery_and_history(self):
        req=self.request()
        legacy=dict(req)
        legacy.pop('currentRelease')
        with self.assertRaisesRegex(RuntimeError,'MAIN_SOURCE'):
            first.check_release(legacy,self.history)
        self.history.write_bytes(self.raw+b'\n')
        with self.assertRaisesRegex(RuntimeError,'PLATFORM_RELEASE_PIN'):
            first.check_release(req,self.history)
        self.images.pop(current.MAIL_REPO+'@sha256:'+req['previous'])
        with self.assertRaisesRegex(RuntimeError,'MISSING_OR_AMBIGUOUS_IMAGE:previous'):
            current.installed_images(first.BASELINE,{})

    def test_scanner_only(self):
        self.assertEqual((mail.SCANNER_OWNER,mail.SCANNER_GROUP),(0,1000))
        self.replace(mail,'SCANNER_OWNER',os.geteuid())
        self.replace(mail,'SCANNER_GROUP',os.getegid())
        path=self.root/'clamd.conf'
        original=mail.scanner_bytes()
        first.save_once(path,original,os.geteuid())
        with self.assertRaisesRegex(RuntimeError,'SCANNER_PERMISSIONS'):
            mail.scanner_config(path)
        mail.scanner_config(path,install=True)
        mail.scanner_config(path,install=True)
        self.assertEqual(path.read_bytes(),original)
        self.assertEqual(path.stat().st_mode & 0o777,0o640)
        self.assertEqual(self.root.stat().st_mode & 0o777,0o700)
        self.assertEqual(self.env.stat().st_mode & 0o777,0o600)
        with self.assertRaisesRegex(RuntimeError,'SCANNER_PATH'):
            mail.scanner_config(self.env,install=True)
        path.chmod(0o600)
        path.write_bytes(original+b'changed')
        with self.assertRaisesRegex(RuntimeError,'SCANNER_CONFIG'):
            mail.scanner_config(path,install=True)
        self.assertEqual(path.stat().st_mode & 0o777,0o600)
        path.unlink()
        path.symlink_to(self.env)
        with self.assertRaises(OSError):
            mail.scanner_config(path,install=True)
        self.assertEqual(self.env.stat().st_mode & 0o777,0o600)

    def test_bound_backup(self):
        paths=self.long_history()
        compact=self.request()
        request_hash=first.deploy.sha(first.request_bytes(compact))
        _,req=first.check_release(compact,self.history)
        directory=self.root/'state'
        directory.mkdir()
        for name in first.PEERS:
            (directory/(name+'.mail.json')).write_text('{}')
        configs=dict(web={str(self.base):'old'})
        self.replace(first.checks,'CONFIGS',configs,create=True)
        save=first.save_once
        self.replace(first,'save_once',lambda path,data:save(path,data,os.geteuid()))
        self.replace(first.deploy,'verify_backup')
        def backup(role):
            rows=[dict(source=p,sha256=first.checks.file_digest(Path(p))) for p in first.checks.CONFIGS[role]]
            self.assertIn(str(self.env),{r['source'] for r in rows})
            self.assertTrue(set(paths)<={r['source'] for r in rows})
            self.assertTrue({str(p) for p in self.roll.iterdir()}<={r['source'] for r in rows})
            if incomplete:
                rows=[r for r in rows if r['source']!=str(self.roll/'zoeskoul-accounts.complete')]
            (self.root/'manifest.json').write_text(json.dumps(rows))
            return str(self.root)
        self.replace(first.checks,'backup',side_effect=backup)
        incomplete=False
        first.bound_backup(req,directory,request_hash)
        receipt=json.loads((directory/'current-release.json').read_bytes())
        self.assertEqual(receipt['release'],req['currentRelease'])
        self.assertEqual(receipt['requestSha256'],request_hash)
        first.deploy.verify_backup.assert_called_once_with('web',str(self.root))
        incomplete=True
        with self.assertRaisesRegex(RuntimeError,'CURRENT_BACKUP_COVERAGE'):
            first.bound_backup(req,directory,request_hash)
        self.assertIs(first.checks.CONFIGS,configs)
        self.assertEqual(self.history.read_bytes(),self.raw)
