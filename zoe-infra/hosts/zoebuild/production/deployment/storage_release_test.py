from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import Mock, patch
import copy
import json
import deploy
import storage_release as st
import mail_release as mail
from mail_release_test import tenant


def fixture():
    def service(product,digest):
        return dict(image='ghcr.io/jhector1/zoeskoul-'+product+'@sha256:'+digest*64,
                    networks={'private':None},environment={},volumes=[])
    def mount(name):
        return dict(type='bind',source='/private/'+Path(name).name,target=name,
                    read_only=True,bind=dict(create_host_path=False))
    net={'private':dict(external=True,name='private-services')}
    s=service('zoestorage','e')
    s.update(read_only=True,cap_drop=['ALL'],security_opt=['no-new-privileges:true'],
             env_file=['/private/gateway'],environment=dict(ZOESTORAGE_PUBLICATION_ENABLED='1',
             ZOESTORAGE_BIND='private',HOME='/home/node'),volumes=[mount(st.a.MEDIA_TARGET),mount(st.a.PUBLISH_TARGET)])
    t=tenant('a')
    key=mail.route(t)
    d=dict(network='private-services',branch='main',protocol=1,host='test',revision='a'*40,previous='b'*40,
           gateway=dict(name='zoestorage',services={'zoestorage':s},networks=net.copy()),
           keys=dict(zoeai='/private/ai',zoebuild='/private/build'),namespace='a'*32+'/zoemail-r2-test',
           mailFile='/private/mail',mail=dict(source='a'*40,rollbackSource='b'*40,mail='c'*64,previous='d'*64,
           clamd='e'*64,listmonk='f'*64,cluster='1234567890123456789',tenants=[t]))
    for mode,digest in [('remote','c'),('local','d')]:
        app={name:service('zoebuild',digest) for name in st.BUILD}
        for item in app.values():
            item['volumes']=[mount(st.a.MEDIA_TARGET)]
        app[st.BUILD[1]]['volumes'].append(mount(st.a.PUBLISH_TARGET))
        m={'zoemail':service('zoemail',digest),'clamd':{},'listmonk':{}}
        m.update({'zoemail-'+lane:service('zoemail',digest) for lane in mail.LANES})
        for name,item in m.items():
            if name.startswith('zoemail'):
                item['networks']={}
                item['environment']['ZOEMAIL_RUNTIME_LOGIN']='zoe_mail_tenant_'+key
                if name in ('zoemail','zoemail-archive','zoemail-sync','zoemail-inventory'):
                    item['volumes']=[dict(mount(mail.STORAGE_CREDENTIAL),
                                          source=str(mail.PRIVATE/key/'zoemail-r2.json'))]
        d[mode]=dict(zoebuild=dict(name='zoebuild-web',networks=net.copy(),services=app),
                     zoeai=dict(name='zoeai',networks=net.copy(),services={n:service('zoeai',digest) for n in st.AI}),
                     tenants={key:dict(name='zoemail-'+key,services=m,networks={})})
    d.update(intent='activate',fromRelease='bootstrap',cluster=d['mail']['cluster'],
             mailFile='/private/zoemail-r2.json')
    d.pop('revision')
    d.pop('previous')
    d['companions']={}
    for name,product,digest in [(st.SIGNER,'zoebuild-ingress-signer','1'),(st.RENEWAL,'zoebuild','2'),
                                 (st.DATABASE,'database','3')]:
        d['companions'][name]=dict(ref=service(product,digest)['image'],revision='1'*40,private=name==st.DATABASE)
    for mode,revision in [('local','b'),('remote','a')]:
        m=d[mode]
        m['versions']=dict(zoeai=revision*40,zoebuild=revision*40)
        ai=m['zoeai']['services']
        for n,item in ai.items():
            item['environment']['ZOEAI_ROLE']='gateway' if n=='zoeai' else 'worker'
        for n,lane in dict(media='media-generation',generation='application-generation',
                           interactive='interactive,live-edit',research='research').items():
            ai[n]['environment']['ZOEAI_LANES']=lane
        tenant_spec=m['tenants'][key]
        for n in ['clamd','listmonk']:
            ref='vendor/'+n+'@sha256:'+d['mail'][n]
            tenant_spec['services'][n]['image']=ref
            d['companions'][tenant_spec['name']+'-'+n+'-1']=dict(ref=ref,private=False)
    d['candidate']=dict(ref=s['image'],revision='a'*40,base='9'*64,branch='main',protocol=1,
                        platform='linux/amd64',smoke='isolated-pass',run=1,attempt=1)
    return qualify(d)


def qualify(d):
    m=d['remote']
    d['candidate']['ref']=d['gateway']['services'][st.GATE]['image']
    images={st.GATE:dict(ref=d['candidate']['ref'],revision=d['candidate']['revision'])}
    for product in ('zoeai','zoebuild'):
        p=m[product]
        images[p['name']]=dict(ref=p['services'][product]['image'],revision=m['versions'][product])
    for p in m['tenants'].values():
        images[p['name']]=dict(ref=p['services']['zoemail']['image'],revision=d['mail']['source'])
    d['compatibility']=dict(images=images,protocols={k:1 for k in images},reviewSha256='3'*64)
    return d


class StorageRelease(TestCase):
    def setUp(self):
        tmp=TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path=Path(tmp.name)/'state'
        self.engine=Mock()
        self.engine.baseline.return_value=self.engine.accept.return_value={'container':'6'*64}
        self.doc=fixture()

    def state(self):
        return st.load_state(deploy,self.path)

    def plan(self):
        return st.proposal(self.doc,self.state())

    def step(self,action,evidence=None):
        st.transition(deploy,self.plan(),action,self.engine,self.path,evidence)

    def drained(self,action='activate'):
        self.step('drain')
        state=self.state()
        return dict(challenge=state['challenge'],plan=state['plan'],action=action,
                    reviewSha256='a'*64,unresolved=0)

    def deploy(self,action='activate'):
        self.step(action,self.drained(action))
        self.doc['fromRelease']=self.state()['seal']

    def change(self,product,digit):
        if product==st.GATE:
            project=self.doc['gateway']
            self.doc['candidate']['revision']=digit*40
        else:
            project=self.doc['remote'][product]
            self.doc['remote']['versions'][product]=digit*40
        for s in project['services'].values():
            s['image']=s['image'].split('@')[0]+'@sha256:'+digit*64
        qualify(self.doc)

    def test_consecutive_generations_interruptions_rollback_and_replay(self):
        releases=[]
        for product,digit,method in [(None,None,'stop'),('zoeai','2','ready'),
                                     ('zoebuild','3','verify'),(st.GATE,'4','accept')]:
            if product:self.change(product,digit)
            plan=self.plan()
            fault=getattr(self.engine,method)
            fault.side_effect=RuntimeError('interrupted')
            with self.assertRaisesRegex(RuntimeError,'interrupted'):
                self.step('activate',self.drained())
            fault.side_effect=None
            self.assertIn(self.state()['phase'],('stopping','applying'))
            with self.assertRaisesRegex(RuntimeError,'DRAIN'):
                self.step('activate')
            proof=self.drained()
            fresh=self.drained()
            with self.assertRaisesRegex(RuntimeError,'REVIEW'):
                self.step('activate',proof)
            self.step('activate',fresh)
            with self.assertRaisesRegex(RuntimeError,'STALE'):
                st.transition(deploy,plan,'drain',self.engine,self.path)
            self.doc['fromRelease']=self.state()['seal']
            releases.append(self.state()['current'])
        tracks=self.state()['tracks']
        for name,digit,old in [('zoeai-media-1','2','c'),('zoebuild-web-zoebuild-1','3','c'),
                               ('zoestorage-zoestorage-1','4','e')]:
            self.assertTrue(tracks[name]['current'].endswith(digit*64))
            self.assertTrue(tracks[name]['rollback'].endswith(old*64))
        self.doc=dict(intent='rollback',fromRelease=self.state()['seal'])
        self.deploy('rollback')
        self.assertEqual(self.state()['current'],releases[-2])
        self.assertEqual(self.state()['rollback'],releases[-1])
        self.assertTrue(self.state()['tracks']['zoestorage-zoestorage-1']['rollback'].endswith('4'*64))
        parent=self.state()['parent']
        history=[]
        while parent:
            event=st.load_state(deploy,self.path.with_name('storage-event-'+parent+'.json'))
            self.assertEqual(event['seal'],parent)
            history.append(event['phase'])
            parent=event['parent']
        self.assertEqual(history.count('remote'),4)

    def test_reserve_cancel_and_recovery(self):
        self.deploy()
        old=self.state()
        self.change('zoeai','8')
        self.step('reserve')
        self.assertEqual(self.state()['phase'],'reserved')
        self.step('cancel')
        self.assertEqual(self.state()['current'],old['current'])
        self.doc['fromRelease']=self.state()['seal']
        proof=self.drained()
        self.engine.up.side_effect=RuntimeError('partial')
        with self.assertRaisesRegex(RuntimeError,'partial'):
            self.step('activate',proof)
        self.engine.up.side_effect=None
        with self.assertRaisesRegex(RuntimeError,'ALREADY'):
            self.step('cancel')
        self.step('recover',self.drained('recover'))
        self.assertEqual(self.state()['current'],old['current'])
        self.assertEqual(self.state()['tracks'],old['tracks'])

    def test_legacy_requires_separate_evidence(self):
        self.deploy()
        self.doc=dict(intent='rollback',fromRelease=self.state()['seal'])
        with self.assertRaisesRegex(RuntimeError,'NO_REMOTE'):self.plan()
        self.doc.update(intent='legacy',legacyReviewSha256='4'*64)
        proof=self.drained('legacy')
        with self.assertRaisesRegex(RuntimeError,'LEGACY'):self.step('legacy',proof)
        self.step('legacy',dict(proof,legacyReviewSha256='4'*64))
        self.assertEqual(self.state()['phase'],'local')

    def test_uncertain_or_changed(self):
        proof=self.drained()
        with self.assertRaisesRegex(RuntimeError,'REVIEW'):self.step('activate',dict(proof,unresolved=1))
        self.engine.settled.side_effect=RuntimeError('UNSETTLED')
        with self.assertRaisesRegex(RuntimeError,'UNSETTLED'):self.step('activate',proof)
        self.change('zoeai','3')
        with self.assertRaisesRegex(RuntimeError,'UNRECONCILED'):self.step('activate',proof)
        self.engine.up.assert_not_called()

    def test_sql_fence(self):
        engine=st.Docker(deploy)
        engine.run=Mock(return_value=b'')
        p=st.render(self.doc)
        with self.assertRaisesRegex(RuntimeError,'UNSETTLED'):engine.settled(p,True)
        engine.run.return_value=(p['cluster']+'\n').encode()
        engine.settled(p,False)
        sql=engine.run.call_args.args[0][-1]
        for required in ('BEGIN READ ONLY','ZoeStorageMutation','ZoeStorageBufferedDispatch',"action='retire'"):
            self.assertIn(required,sql)

    def test_scope(self):
        p=st.render(self.doc)
        for g in p['remote']:
            for name in g['names']:
                s=g['spec']['services'][name]
                self.assertFalse(s['volumes'])
                self.assertEqual(s['environment'].get('ZOESTORAGE_INTERNAL_URL'),
                                 None if name in st.AI and name!='media' else st.URL)
        self.assertTrue(p['local'][1]['spec']['services']['zoebuild']['volumes'])
        self.assertEqual(p['gateway']['spec']['services'][st.GATE]['environment']['ZOESTORAGE_RECLAMATION_ENABLED'],'0')
        self.doc['qualification']=dict(scope=st.signature(p),dockerSha256='1'*64,providerSha256='2'*64,recoverySha256='3'*64)
        self.assertEqual(st.render(self.doc)['gateway']['spec']['services'][st.GATE]['environment']['ZOESTORAGE_RECLAMATION_ENABLED'],'1')
        self.change('zoeai','2')
        with self.assertRaisesRegex(RuntimeError,'QUALIFICATION'):st.render(self.doc)

    def test_drift(self):
        for field,value in [('branch','feature'),('protocol',0),('network','host')]:
            with self.assertRaises(RuntimeError):st.render(dict(fixture(),**{field:value}))
        for bad in [dict(image='app:latest'),dict(privileged=True),dict(volumes=[dict(target='/home/node')]),
                    dict(volumes=[dict(source='/private',target='/keys')])]:
            d=fixture()
            d['remote']['zoebuild']['services']['zoebuild'].update(bad)
            with self.assertRaises(RuntimeError):st.render(d)
        for mutation in [lambda d:d['companions'].pop(st.SIGNER),
                         lambda d:d['remote']['zoeai']['services'].update(unknown={}),
                         lambda d:d['compatibility']['protocols'].update(zoeai=2),
                         lambda d:d['gateway']['services'][st.GATE].update(cap_add=['SYS_ADMIN']),
                         lambda d:d['candidate'].update(platform='linux/arm64'),
                         lambda d:d['remote']['versions'].update(zoeai='f'*40)]:
            d=fixture()
            mutation(d)
            with self.assertRaises(RuntimeError):st.render(d)

    def test_network_isolation(self):
        p=st.render(self.doc)
        engine=st.Docker(deploy)
        peers={st.DATABASE:dict(Id='db')}
        network=dict(Name=p['network'],Driver='bridge',Containers={'db':{},'unknown':{}})
        engine.run=Mock(return_value=json.dumps([network]).encode())
        with self.assertRaisesRegex(RuntimeError,'NETWORK_PEERS'):
            engine.networks(p,{},peers)

    def test_manifest_tamper(self):
        self.deploy()
        deploy.atomic(self.path,dict(self.state(),phase='local'))
        with self.assertRaisesRegex(RuntimeError,'STATE'):self.plan()

    def test_qualification_is_file_and_scope_bound(self):
        folder=self.path.parent.resolve()
        engine=st.Docker(deploy,folder)
        q={'scope':'5'*64}
        for lane in ('docker','provider','recovery'):
            raw=json.dumps(dict(lane=lane,scope=q['scope'],passed=True)).encode()
            (folder/(lane+'.json')).write_bytes(raw)
            q[lane+'Sha256']=st.a.sha(raw)
        with patch.object(mail,'protected'):
            engine.qualified(q)
            with self.assertRaisesRegex(RuntimeError,'SCOPE'):engine.qualified(dict(q,scope='4'*64))
            (folder/'provider.json').write_bytes(b'{}')
            with self.assertRaisesRegex(RuntimeError,'RECEIPT'):engine.qualified(q)

    def test_live_shape_and_credentials(self):
        # Drive the actual Docker inventory, peer and verification methods.
        p=st.render(self.doc)
        remote=dict(mode='remote',config=p)
        engine=st.Docker(deploy)
        engine.releases=[remote]
        engine.gateway_env={'ZOESTORAGE_DATABASE_URL=fixture'}
        engine.keys={'zoeai':'ZOESTORAGE_AI_SECRET=test','zoebuild':'ZOESTORAGE_BUILD_SECRET=test'}
        rows={}
        nets={v['name']:dict(Driver='bridge',Name=v['name'],Containers={},Internal=k!='private',
              Labels={'zoemail.scope':'mail_storage','zoemail.tenant':k.removeprefix('mail_')})
              for k,v in p['gateway']['spec']['networks'].items()}

        def add(name,ref,project='',service='',spec=None,networks=None):
            image=engine.ids.setdefault(ref,st.signature(ref))
            cid=st.signature(name)
            labels={'com.docker.compose.project':project,'com.docker.compose.service':service}
            row=dict(Name='/'+name,Id=cid,Image=image,State=dict(Running=True,Health=dict(Status='healthy')),
                     Config=dict(Image=ref,Env=[],Labels=labels),Mounts=[],
                     HostConfig=dict(Privileged=False),NetworkSettings=dict(Networks={}))
            rows[name]=row
            for net in networks or []:
                row['NetworkSettings']['Networks'][net]=dict(Aliases=[service])
                if net in nets:nets[net]['Containers'][cid]={}
            if spec:
                env=row['Config']['Env']
                env.extend(k+'='+v for k,v in spec['environment'].items())
                if service==st.GATE:
                    row['Config']['User']='node'
                    row['HostConfig'].update(ReadonlyRootfs=True,CapDrop=['ALL'],SecurityOpt=['no-new-privileges'])
                    env.extend(engine.gateway_env)
                elif service in st.BUILD or service=='media':
                    env.append(engine.keys['zoeai' if service=='media' else 'zoebuild'])
                row['Mounts']=[dict(Type='bind',Source=v['source'],Destination=v['target'],RW=False)
                               for v in spec.get('volumes',[])]

        for name,b in p['companions'].items():
            add(name,b['ref'],networks=[p['network']] if b['private'] else [])
        for g in st.groups(remote):
            spec=g['spec']
            for service in g['names']:
                s=spec['services'][service]
                add(spec['name']+'-'+service+'-1',g['ref'],spec['name'],service,s,
                    [spec['networks'][n]['name'] for n in s['networks']])
        def run(args):
            if args[0]=='ps':return ' '.join(r['Id'] for r in rows.values()).encode()
            if args[0]=='container':return json.dumps(list(rows.values()))
            if args[0]=='network':return json.dumps([nets[args[-1]]])
            self.assertEqual(args[0],'exec')
        engine.run=run
        self.assertEqual(set(engine.accept(remote)),set(rows))
        original=copy.deepcopy(rows)
        for mutate in [lambda:rows.pop(st.RENEWAL),
                       lambda:rows[st.SIGNER].update(Image='other'),
                       lambda:rows['zoeai-interactive-1']['Config']['Env'].append(engine.keys['zoeai']),
                       lambda:rows['zoestorage-zoestorage-1']['HostConfig'].update(CapAdd=['SYS_ADMIN']),
                       lambda:rows['zoestorage-zoestorage-1']['Config']['Env'].append('ZOESTORAGE_RECLAMATION_ENABLED=1'),
                       lambda:rows['zoeai-media-1']['State']['Health'].update(Status='starting'),
                       lambda:rows['zoebuild-web-zoebuild-1']['Mounts'].append(
                           dict(Source='/private',Destination='/keys',Type='bind',RW=False))]:
            mutate()
            with self.assertRaises(RuntimeError):engine.accept(remote)
            rows=copy.deepcopy(original)

    def test_independent_mail_upgrade_and_interrupted_rollback(self):
        self.deploy()
        before=self.state()['current']
        self.doc['mail'].update(source='9'*40,mail='8'*64)
        for project in self.doc['remote']['tenants'].values():
            for name,s in project['services'].items():
                if name.startswith('zoemail'):s['image']=s['image'].split('@')[0]+'@sha256:'+'8'*64
        qualify(self.doc)
        self.deploy()
        self.doc=dict(intent='rollback',fromRelease=self.state()['seal'])
        self.engine.verify.side_effect=RuntimeError('failed')
        with self.assertRaisesRegex(RuntimeError,'failed'):self.deploy('rollback')
        self.engine.verify.side_effect=None
        self.deploy('rollback')
        self.assertEqual(self.state()['current'],before)

    def test_compatibility_receipt_must_match_mixed_revisions(self):
        path=self.path.resolve()
        expected=st.render(self.doc)['compatibility']
        engine=st.Docker(deploy,compatibility=path)
        raw=json.dumps(dict(images=expected['images'],protocols=expected['protocols'],
                            branch='main',passed=True)).encode()
        path.write_bytes(raw)
        with patch.object(mail,'protected'):
            with self.assertRaisesRegex(RuntimeError,'RECEIPT'):engine.compatible(expected)
            expected['reviewSha256']=st.a.sha(raw)
            engine.compatible(expected)
            expected['images']['zoeai']['revision']='f'*40
            with self.assertRaisesRegex(RuntimeError,'SCOPE'):engine.compatible(expected)

    def test_integrated_cli_mutation_requires_canonical_admission(self):
        for action in ('reserve','cancel','drain','activate','rollback','legacy','recover'):
            with patch.object(deploy,'lock') as lock:
                with self.assertRaisesRegex(RuntimeError,'STORAGE_CANONICAL_ADMISSION_QUALIFICATION_REQUIRED'):
                    st.main(deploy,[action,'/unused-manifest.json'])
                lock.assert_not_called()

    def test_deployment_lock_and_pending_admission(self):
        import os
        base=self.path.parent
        self.path=base/'storage-transition.json'
        hk=Mock()
        pending=hk.engine.pending_release_admission
        pending.return_value=None
        with patch.object(deploy,'BASE',base),patch.object(deploy.c,'host_housekeeper',return_value=hk):
            lock=base/'deployment.lock'
            self.deploy()
            with self.assertRaisesRegex(RuntimeError,'TRANSITION'):deploy.lock(lock)
            fd=deploy.lock(lock,storage=True)
            try:
                with self.assertRaisesRegex(RuntimeError,'RUNNING'):deploy.lock(lock,storage=True)
            finally:os.close(fd)
            pending.return_value={'pending':True}
            with self.assertRaisesRegex(RuntimeError,'ADMISSION'):deploy.lock(lock,storage=True)

    def test_release_head_is_consumed_by_scheduled_housekeeper(self):
        import importlib.util
        import os
        path=deploy.retention_source().with_name('housekeeper.py')
        spec=importlib.util.spec_from_file_location('storage_hk',path)
        hk=importlib.util.module_from_spec(spec)
        spec.loader.exec_module(hk)
        self.path=self.path.parent.resolve()/'storage-transition.json'
        self.engine.accept.side_effect=lambda r:{n:st.signature(n) for n in st.tracks(r,{})}
        self.deploy()
        self.change(st.GATE,'7')
        self.deploy()
        name='zoestorage-zoestorage-1'
        repo=mail.STORAGE_IMAGE.split('@')[0]
        pair=self.state()['tracks'][name]
        images=[dict(Id='sha256:'+letter*64,RepoDigests=[mail.STORAGE_IMAGE+letter*64],
                     Config=dict(Labels={'org.opencontainers.image.revision':rev*40}))
                for letter,rev in [('7','7'),('e','a')]]
        rows={name:dict(Id=st.signature(name),Image=images[0]['Id'],Config=dict(Image=pair['current']))}
        with patch.object(hk.engine,'EVIDENCE_UID',os.getuid()):
            proof=hk.storage_pairs(self.path.parent,'web','test',repo,images,rows)
            self.assertEqual(proof[name],dict(current=mail.STORAGE_IMAGE+'7'*64,rollback=mail.STORAGE_IMAGE+'e'*64))


class HostingCohort(TestCase):
    def setUp(self):
        self.doc=d=fixture()
        d['hosting']=json.loads(Path(__file__).with_name('hosting-compose.fixture.json').read_text())
        app=d['remote']['zoebuild']
        app['networks']['control']=dict(external=True,name='zoehosting-private')
        web=app['services']['zoebuild']
        web['networks']['control']=None
        web['environment']['ZOEHOSTING_INTERNAL_URL']='http://zoehosting:8079'
        for name in st.BUILD[:2]:app['services'][name]['environment']['ZOEHOSTING_MODE']='private'
        d['keys'].update(source='/private/source',hosting='/private/hosting')
        ref=d['hosting']['services']['zoehosting']['image']
        d['hostingCandidate']=dict(d['candidate'],ref=ref)
        d['compatibility']['images']['zoehosting']=dict(ref=ref,revision=d['hostingCandidate']['revision'])
        d['compatibility']['protocols']['zoehosting']=1

    def test_role_split_and_no_synthetic_rollback(self):
        release=st.proposal(self.doc,{})['target']
        group=next(g for g in st.groups(release) if g['spec']['name']=='zoehosting')
        api,worker=[group['spec']['services'][n] for n in st.HOSTING]
        self.assertEqual(api['env_file'],['/etc/zoehosting/api.env','/private/source'])
        self.assertEqual(worker['env_file'],['/etc/zoehosting/worker.env','/private/hosting','/private/source'])
        for n in st.HOSTING:self.assertIsNone(st.tracks(release,{})['zoehosting-'+n+'-1']['rollback'])

    def test_no_silent_enrollment_on_legacy_head(self):
        current=st.proposal(fixture(),{})['target']
        self.doc['fromRelease']='a'*64
        with self.assertRaisesRegex(RuntimeError,'STORAGE_SCOPE_CHANGE'):
            st.proposal(self.doc,dict(current=current,phase='remote',seal=self.doc['fromRelease']))

    def test_rejects_wrong_mode_privileges_and_reused_keys(self):
        for change in (lambda d:d['keys'].update(hosting=d['keys']['source']),
                       lambda d:d['hosting']['services']['zoehosting'].update(ports=['8079:8079']),
                       lambda d:d['hosting']['services']['zoehosting-worker'].update(env_file=['/private/build']),
                       lambda d:d['hosting']['services']['zoehosting-worker']['networks'].update(control=None),
                       lambda d:d['remote']['zoebuild']['services'][st.BUILD[1]]['environment'].pop('ZOEHOSTING_MODE'),
                       lambda d:d['hostingCandidate'].update(protocol=2)):
            d=copy.deepcopy(self.doc)
            change(d)
            with self.assertRaises(RuntimeError):st.render(d)

    def test_no_legacy_reversal_while_hosting_enrolled(self):
        current=st.proposal(self.doc,{})['target']
        self.doc.update(intent='legacy',legacyReviewSha256='c'*64,fromRelease='a'*64)
        with self.assertRaisesRegex(RuntimeError,'STORAGE_HOSTING_DRAIN_REQUIRED'):
            st.proposal(self.doc,dict(current=current,phase='remote',seal=self.doc['fromRelease']))
