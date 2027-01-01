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

    def first_ai(self):
        self.doc['firstAIEnrollment']=True
        del self.doc['local']['zoeai']
        del self.doc['local']['versions']['zoeai']

    def test_first_ai_enrollment_plan_no_synthetic_baseline_or_rollback(self):
        self.first_ai()
        plan=self.plan()
        cfg=plan['target']['config']
        self.assertTrue(cfg['firstAIEnrollment'])
        self.assertNotIn('zoeai', {g['spec']['name'] for g in cfg['local']})
        local=st.tracks(dict(mode='local',config=cfg),{})
        self.assertFalse(any(n.startswith('zoeai-') for n in local))
        remote=st.tracks(plan['target'],local)
        for name in st.AI:
            pair=remote['zoeai-'+name+'-1']
            self.assertEqual(pair['current'],self.doc['remote']['zoeai']['services'][name]['image'])
            self.assertIsNone(pair['rollback'])
            self.assertIsNone(pair['rollbackRevision'])
        # Planning is deterministic and does not write a journal or call Docker.
        self.assertEqual(plan,self.plan())
        self.assertFalse(self.path.exists())
        self.assertEqual(self.engine.mock_calls,[])

    def test_first_install_stage_bound_to_reservation_and_exact_retry(self):
        self.first_ai()
        with self.assertRaisesRegex(RuntimeError,'DRAIN_REQUIRED'):self.step('stage-first')
        self.step('reserve')
        plan=self.plan()
        refs=[plan['target']['config']['gateway']['ref'],self.doc['remote']['zoeai']['services']['zoeai']['image']]
        self.engine.stage_first.return_value={ref:'sha256:'+str(i+1)*64 for i,ref in enumerate(refs)}
        self.step('stage-first')
        state=self.state()
        self.assertEqual(state['phase'],'reserved')
        self.assertEqual(state['firstAdmission'],self.engine.stage_first.return_value)
        self.engine.stage_first.assert_called_once_with(plan)
        self.engine.stop.assert_not_called()
        self.engine.up.assert_not_called()
        self.step('stage-first')
        self.assertEqual(self.state(),state)
        self.engine.stage_first.return_value={ref:'sha256:'+str(i+3)*64 for i,ref in enumerate(refs)}
        with self.assertRaisesRegex(RuntimeError,'FIRST_ADMISSION_DRIFT'):self.step('stage-first')
        self.assertEqual(self.state(),state)

    def test_first_install_consumer_stage_requires_first_receipt_and_exact_retry(self):
        self.first_ai();self.step('reserve')
        with self.assertRaisesRegex(RuntimeError,'CONSUMER_ADMISSION_RESERVATION'):self.step('stage-consumers')
        cfg=self.plan()['target']['config']
        self.engine.stage_first.return_value={g['ref']:'sha256:'+str(i+1)*64 for i,g in enumerate([cfg['gateway'],* [g for g in cfg['remote'] if g['spec']['name']=='zoeai']])}
        self.step('stage-first')
        self.engine.stage_consumers.return_value={g['ref']:'sha256:'+str(i+4)*64 for i,g in enumerate(g for g in cfg['remote'] if g['spec']['name'] not in st.first_only_projects(cfg))}
        self.step('stage-consumers');state=self.state()
        self.assertEqual(state['consumerAdmission'],self.engine.stage_consumers.return_value)
        self.step('stage-consumers');self.assertEqual(state,self.state())
        self.engine.stop.assert_not_called();self.engine.up.assert_not_called()

    def stage_first_install(self):
        self.step('reserve')
        first,consumers=st.first_admission_refs(self.plan()['target']['config'])
        ids={ref:'sha256:'+format(i+1,'064x') for i,ref in enumerate(sorted(first|consumers))}
        self.engine.stage_first.return_value={ref:ids[ref] for ref in first}
        self.engine.stage_consumers.return_value={ref:ids[ref] for ref in consumers}
        self.step('stage-first')
        self.step('stage-consumers')
        self.started={}
        self.engine.startup_snapshot.side_effect=lambda g:copy.deepcopy(self.started.get(
            g['spec']['name'],{n:None for n in g['names']}))
        def up(g):
            project=g['spec']['name']
            self.started[project]={n:dict(id=st.signature(project+'-'+n),image=ids[g['ref']],ref=g['ref'],
                status='running',running=True,started='fixture',restarts=0) for n in g['names']}
        self.engine.up.side_effect=up
        self.engine.accept.side_effect=lambda release:{project+'-'+n+'-1':row['id']
            for project,rows in self.started.items() for n,row in rows.items()}
        return ids

    def test_first_install_drain_requires_both_admission_receipts(self):
        self.first_ai()
        with self.assertRaisesRegex(RuntimeError,'FIRST_INSTALL_ADMISSION_REQUIRED'):self.step('drain')
        self.assertEqual(self.state()['phase'],'reserved')
        self.engine.stop.assert_not_called()
        first,consumers=st.first_admission_refs(self.plan()['target']['config'])
        self.engine.stage_first.return_value={ref:'sha256:'+format(i+1,'064x') for i,ref in enumerate(sorted(first|consumers)) if ref in first}
        self.step('stage-first')
        with self.assertRaisesRegex(RuntimeError,'FIRST_INSTALL_ADMISSION_REQUIRED'):self.step('drain')
        self.engine.stop.assert_not_called()
        ids=self.stage_first_install()
        self.step('drain')
        self.engine.verify_admitted.assert_called_once_with(ids)
        self.assertEqual(self.state()['phase'],'drained')

    def test_combined_drain_adopts_exact_reserved_cohort_without_stopping(self):
        self.first_ai();ids=self.stage_first_install();plan=self.plan();guard=Mock()
        before=self.state()
        result=st.adopt_combined_drain(deploy,plan,self.engine,self.path,assert_fenced=guard)
        self.assertEqual(result['phase'],'drained')
        self.assertEqual(result['combinedDrain'],st.signature(plan))
        self.engine.verify_admitted.assert_called_once_with(ids)
        self.engine.verify_combined_drain.assert_called_once_with(before['current'],plan['target']['config'],before['instances'])
        self.engine.stop.assert_not_called();self.engine.up.assert_not_called()
        self.assertEqual(st.adopt_combined_drain(deploy,plan,self.engine,self.path,assert_fenced=guard),result)
        self.assertEqual(self.state(),result)

    def test_combined_drain_requires_real_guard_and_admission(self):
        self.first_ai();self.step('reserve');plan=self.plan();before=self.state()
        guard=Mock()
        with self.assertRaisesRegex(RuntimeError,'ADMISSION_REQUIRED'):
            st.adopt_combined_drain(deploy,plan,self.engine,self.path,assert_fenced=guard)
        self.assertEqual(self.state(),before);guard.assert_not_called()
        self.stage_first_install();plan=self.plan();before=self.state()
        guard.side_effect=RuntimeError('fence lost')
        with self.assertRaisesRegex(RuntimeError,'fence lost'):
            st.adopt_combined_drain(deploy,plan,self.engine,self.path,assert_fenced=guard)
        self.assertEqual(self.state(),before);self.engine.stop.assert_not_called()
        guard.side_effect=None
        self.engine.verify_combined_drain.side_effect=RuntimeError('container drift')
        with self.assertRaisesRegex(RuntimeError,'container drift'):
            st.adopt_combined_drain(deploy,plan,self.engine,self.path,assert_fenced=guard)
        self.assertEqual(self.state(),before)

    def test_combined_docker_drain_rejects_changed_original_or_new_container(self):
        self.first_ai();plan=self.plan();config=plan['target']['config'];current=dict(mode='local',config=config)
        engine=st.Docker(Mock());rows={};expected={};peers={}
        for g in st.groups(current):
            ref=g['ref'];engine.ids[ref]='sha256:'+st.signature(ref)
            for n in g['names']:
                pair=(g['spec']['name'],n);name='-'.join([*pair,'1']);cid=st.signature(name)
                expected[name]=cid
                rows[pair]=dict(Id=cid,Image=engine.ids[ref],Config=dict(Image=ref),
                    State=dict(Status='exited',Running=False,Restarting=False,OOMKilled=False,ExitCode=0),
                    HostConfig=dict(RestartPolicy=dict(Name='no',MaximumRetryCount=0)))
        for name in config['companions']:
            cid=st.signature(name);expected[name]=cid
            peers[name]=dict(Id=cid,State=dict(Status='running',Running=True,Restarting=False,OOMKilled=False))
        engine.inventory=Mock(return_value=rows);engine.peers=peers
        engine.verify_combined_drain(current,config,expected)
        pair=next(iter(rows));original=copy.deepcopy(rows[pair]);rows[pair]['Id']='f'*64
        with self.assertRaisesRegex(RuntimeError,'STOPPED_IDENTITY'):engine.verify_combined_drain(current,config,expected)
        rows[pair]=original;rows[pair]['State']['Running']=True
        with self.assertRaisesRegex(RuntimeError,'WRITER_NOT_STOPPED'):engine.verify_combined_drain(current,config,expected)
        rows[pair]['State']['Running']=False;rows[(st.GATE,st.GATE)]=original
        with self.assertRaisesRegex(RuntimeError,'STOPPED_ROSTER'):engine.verify_combined_drain(current,config,expected)
        del rows[(st.GATE,st.GATE)];peers[next(iter(peers))]['Id']='e'*64
        with self.assertRaisesRegex(RuntimeError,'COMPANION_DRIFT'):engine.verify_combined_drain(current,config,expected)

    def test_combined_drain_rejects_ordinary_drain_receipt(self):
        self.first_ai();self.stage_first_install();self.step('drain');before=self.state()
        with self.assertRaisesRegex(RuntimeError,'DRAIN_ORIGIN'):
            st.adopt_combined_drain(deploy,self.plan(),self.engine,self.path,assert_fenced=Mock())
        self.assertEqual(self.state(),before)

    def test_first_install_revalidates_ids_before_apply_and_retry(self):
        self.first_ai();ids=self.stage_first_install()
        self.engine.verify_admitted.side_effect=RuntimeError('STORAGE_ADMITTED_IMAGE_DRIFT')
        with self.assertRaisesRegex(RuntimeError,'ADMITTED_IMAGE_DRIFT'):self.step('drain')
        self.engine.stop.assert_not_called()
        self.engine.verify_admitted.side_effect=None
        proof=self.drained()
        self.engine.verify_admitted.side_effect=RuntimeError('STORAGE_ADMITTED_IMAGE_DRIFT')
        with self.assertRaisesRegex(RuntimeError,'ADMITTED_IMAGE_DRIFT'):self.step('activate',proof)
        self.engine.up.assert_not_called()
        self.assertEqual(self.state()['phase'],'drained')
        self.engine.verify_admitted.side_effect=None
        self.step('activate',proof)
        self.assertEqual(self.state()['phase'],'remote')
        self.engine.verify_admitted.assert_called_with(ids)

    def test_first_startup_lost_reply_reconciles_without_recreating(self):
        self.first_ai();self.stage_first_install();proof=self.drained()
        actual=self.engine.up.side_effect
        def lost(g):
            actual(g)
            raise RuntimeError('lost reply')
        self.engine.up.side_effect=lost
        with self.assertRaisesRegex(RuntimeError,'lost reply'):self.step('activate',proof)
        self.assertEqual(self.state()['phase'],'applying')
        self.assertIsNone(self.state()['startup'][0]['verified'])
        self.engine.up.side_effect=actual
        self.step('activate',proof)
        self.assertEqual(self.state()['phase'],'remote')
        self.assertEqual([x.args[0]['spec']['name'] for x in self.engine.up.call_args_list],
                         [g['spec']['name'] for g in st.groups(self.state()['current'])])

    def test_first_startup_missing_or_partial_outcome_never_retries(self):
        self.first_ai();self.stage_first_install();proof=self.drained()
        self.engine.up.side_effect=RuntimeError('no reply')
        with self.assertRaisesRegex(RuntimeError,'no reply'):self.step('activate',proof)
        with self.assertRaisesRegex(RuntimeError,'OUTCOME_REVIEW'):self.step('activate',proof)
        with self.assertRaisesRegex(RuntimeError,'FORWARD_REVIEW'):self.step('drain')
        self.assertEqual(self.engine.up.call_count,1)
        self.assertEqual(self.state()['phase'],'applying')

    def test_first_startup_partial_ai_group_never_recreates(self):
        self.first_ai();self.stage_first_install();proof=self.drained()
        actual=self.engine.up.side_effect
        def partial(g):
            actual(g)
            if g['spec']['name']=='zoeai':
                self.started['zoeai']['media']=None
                raise RuntimeError('partial group')
        self.engine.up.side_effect=partial
        with self.assertRaisesRegex(RuntimeError,'partial group'):self.step('activate',proof)
        with self.assertRaisesRegex(RuntimeError,'OUTCOME_REVIEW:zoeai'):self.step('activate',proof)
        self.assertEqual(self.engine.up.call_count,2)
        self.assertIsNone(self.state()['startup'][1]['verified'])

    def test_first_startup_observation_binds_running_container_identity(self):
        self.first_ai();p=self.plan()['target']['config']
        g=next(g for g in p['remote'] if g['spec']['name']=='zoeai')
        engine=st.Docker(deploy);engine.plan=p
        row=dict(Id='a'*64,Image='sha256:'+'b'*64,Config=dict(Image=g['ref']),RestartCount=0,
                 State=dict(Status='running',Running=True,StartedAt='fixture'))
        engine.inventory=Mock(return_value={('zoeai','media'):row})
        live=engine.startup_snapshot(g)
        self.assertEqual(set(live),set(st.AI));self.assertIsNone(live['interactive'])
        self.assertEqual(live['media'],dict(id=row['Id'],image=row['Image'],ref=g['ref'],status='running',
                                          running=True,started='fixture',restarts=0))
        row['State']['Paused']=True
        self.assertFalse(engine.startup_snapshot(g)['media']['running'])

    def test_first_startup_completed_identity_cannot_change(self):
        self.first_ai();self.stage_first_install();proof=self.drained()
        actual=self.engine.up.side_effect
        def fail_second(g):
            if g['spec']['name']!=st.GATE:raise RuntimeError('failed second')
            actual(g)
        self.engine.up.side_effect=fail_second
        with self.assertRaisesRegex(RuntimeError,'failed second'):self.step('activate',proof)
        self.started[st.GATE][st.GATE]['id']='9'*64
        with self.assertRaisesRegex(RuntimeError,'IDENTITY_DRIFT'):self.step('activate',proof)
        self.assertEqual(self.engine.up.call_count,2)

    def test_first_startup_receipt_drift_denied(self):
        self.first_ai();self.stage_first_install();proof=self.drained()
        self.engine.up.side_effect=RuntimeError('no reply')
        with self.assertRaisesRegex(RuntimeError,'no reply'):self.step('activate',proof)
        with self.assertRaisesRegex(RuntimeError,'REVIEW_DRIFT'):
            self.step('activate',dict(proof,reviewSha256='8'*64))
        self.assertEqual(self.engine.up.call_count,1)

    def test_first_startup_final_acceptance_drift_denied(self):
        self.first_ai();self.stage_first_install();proof=self.drained()
        self.engine.accept.side_effect=None
        self.engine.accept.return_value={}
        with self.assertRaisesRegex(RuntimeError,'ACCEPTANCE_DRIFT'):self.step('activate',proof)
        self.assertEqual(self.state()['phase'],'applying')

    def test_first_install_rejects_wrong_receipt_roster_and_duplicate_ids(self):
        self.first_ai();self.stage_first_install()
        cfg=self.plan()['target']['config'];state=self.state()
        for bad in (dict(state,firstAdmission={}),dict(state,consumerAdmission={'wrong':'sha256:'+'1'*64}),
                    dict(state,consumerAdmission={ref:next(iter(state['firstAdmission'].values())) for ref in state['consumerAdmission']})):
            with self.assertRaisesRegex(RuntimeError,'ADMISSION'):st.first_admission_ids(bad,cfg)

    def test_admitted_docker_ids_must_match_inspected_images(self):
        engine=st.Docker(deploy);ref='ghcr.io/jhector1/zoeskoul-zoeai@sha256:'+'a'*64
        expected={ref:'sha256:'+'b'*64}
        with self.assertRaisesRegex(RuntimeError,'ADMITTED_IMAGE_DRIFT'):engine.verify_admitted(expected)
        engine.ids[ref]='sha256:'+'c'*64
        with self.assertRaisesRegex(RuntimeError,'ADMITTED_IMAGE_DRIFT'):engine.verify_admitted(expected)
        engine.ids.update(expected);engine.verify_admitted(expected)

    def test_first_enrollment_cancel_and_retry(self):
        self.first_ai()
        self.step('reserve')
        self.step('cancel')
        self.assertEqual(self.state()['phase'],'local')
        self.assertFalse(any(n.startswith('zoeai-') for n in self.state()['tracks']))
        self.doc['fromRelease']=self.state()['seal']
        self.stage_first_install()
        self.deploy()
        for name in st.AI:
            self.assertIsNone(self.state()['tracks']['zoeai-'+name+'-1']['rollback'])

    def test_first_enrollment_live_baseline_rejects_existing_ai_even_stopped(self):
        self.first_ai()
        p=self.plan()['target']['config']
        engine=st.Docker(deploy)
        engine.releases=[dict(mode='local',config=p)]
        engine.ids={g['ref']:st.signature(g['ref']) for g in p['local']}
        row=dict(Name='/zoeai-media-1',Id='id',Image='image',State=dict(Running=False),
                 Config=dict(Image='sha256:'+'8'*64,Labels={}),Mounts=[])
        for variant in (
            row,
            dict(row,Name='/renamed',Config=dict(Image='sha256:'+'8'*64,
                Labels={'com.docker.compose.project':'zoeai'})),
            dict(row,Name='/renamed',Config=dict(Image='ghcr.io/jhector1/zoeskoul-zoeai:old',Labels={})),
        ):
            engine.run=Mock(side_effect=[b'id',json.dumps([variant]).encode()])
            with self.assertRaisesRegex(RuntimeError,'FIRST_ENROLLMENT_ALREADY_PRESENT'):
                engine.inventory(p)

    def test_first_enrollment_partial_stop_and_local_acceptance(self):
        self.first_ai()
        target=self.plan()['target']; p=target['config']
        engine=st.Docker(deploy);engine.plan=p
        ai=next(g for g in p['remote'] if g['spec']['name']=='zoeai')
        engine.inventory=Mock(return_value={})
        engine.compose=Mock()
        engine.stop(ai)
        engine.compose.assert_not_called()
        engine.inventory.return_value={('zoeai','media'):dict(State=dict(Running=True))}
        engine.stop(ai)
        engine.compose.assert_called_once_with(dict(ai,names=['media']),['stop','--timeout','940'])
        engine.verify=Mock()
        engine.peers={}
        with self.assertRaisesRegex(RuntimeError,'FIRST_ENROLLMENT_STILL_RUNNING'):
            engine.accept(dict(mode='local',config=p))
        engine.inventory.return_value[('zoeai','media')]=dict(Id='id',Name='/zoeai-media-1',State=dict(Running=False))
        self.assertEqual(engine.accept(dict(mode='local',config=p)),{})

    def test_first_ai_enrollment_requires_explicit_complete_asymmetric_roster(self):
        baseline=copy.deepcopy(self.doc)
        for change in (
            lambda d:d.update(firstAIEnrollment=True),
            lambda d:d.update(firstAIEnrollment='true'),
            lambda d:d['local'].pop('zoeai'),
            lambda d:d['remote']['zoeai']['services'].pop('media'),
        ):
            d=copy.deepcopy(baseline)
            change(d)
            with self.assertRaises(RuntimeError):st.proposal(d,{})
        self.first_ai()
        self.doc['remote']['versions'].pop('zoeai')
        with self.assertRaisesRegex(RuntimeError,'PRODUCT_VERSIONS'):self.plan()

    def test_first_ai_enrollment_cannot_rewrite_existing_baseline(self):
        self.deploy()
        self.first_ai()
        with self.assertRaisesRegex(RuntimeError,'AI_ENROLLMENT_CHANGE'):self.plan()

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

    def test_first_ai_and_hosting_have_no_prior_release_tracks(self):
        self.doc['firstAIEnrollment']=True
        del self.doc['local']['zoeai']
        del self.doc['local']['versions']['zoeai']
        release=st.proposal(self.doc,{})['target']
        cfg=release['config']
        local=st.tracks(dict(mode='local',config=cfg),{})
        expected={'zoeai','zoebuild-web','zoehosting'}|{p['name'] for p in self.doc['remote']['tenants'].values()}
        self.assertEqual({g['spec']['name'] for g in cfg['remote']},expected)
        remote=st.tracks(release,local)
        names=['zoeai-'+n+'-1' for n in st.AI]+['zoehosting-'+n+'-1' for n in st.HOSTING]+['zoestorage-zoestorage-1']
        for name in names:
            self.assertNotIn(name,local)
            self.assertIsNone(remote[name]['rollback'])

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


    def closed_engine(self):
        release=st.proposal(self.doc,{})['target']
        engine=st.Docker(deploy);engine.plan=release['config']
        snapshot=dict(cluster=engine.plan['cluster'],database='zoeskoul',clean=True,mode='closed',generation=2,
                      tickets=[],schema={'20270102040000_zoehosting_delegation':'a'*64})
        engine.hosting_snapshot=Mock(side_effect=lambda:copy.deepcopy(snapshot))
        group=next(g for g in st.groups(release) if g['spec']['name']=='zoehosting')
        engine.ids[group['ref']]='sha256:'+'f'*64
        rows={('zoehosting',n):dict(Id=n,Image=engine.ids[group['ref']],Config=dict(Image=group['ref']),
                                   State=dict(Running=True,Health=dict(Status='unhealthy'))) for n in group['names']}
        engine.inventory=Mock(return_value=rows)
        engine.compose=Mock();engine.run=Mock()
        return engine,group,snapshot

    def test_closed_hosting_start_uses_preflight_not_readiness(self):
        engine,group,snapshot=self.closed_engine()
        engine.prepare_closed_hosting(engine.plan);engine.up(group)
        self.assertNotIn('--wait',engine.compose.call_args.args[1])
        calls=[c.args[0] for c in engine.run.call_args_list]
        self.assertEqual({c[1] for c in calls},set(st.HOSTING))
        self.assertTrue(all('/preflight' in c[-1] and '/ready' not in c[-1] for c in calls))
        # Unrelated groups and later ordinary updates still wait for health.
        engine.up(engine.plan['gateway'])
        self.assertIn('--wait',engine.compose.call_args.args[1])
        engine.closed_hosting=None;engine.up(group)
        self.assertIn('--wait',engine.compose.call_args.args[1])

    def test_closed_hosting_gate_drift_and_pending_ticket_deny(self):
        engine,group,snapshot=self.closed_engine()
        snapshot['tickets']=[{'ticket':'unresolved'}]
        with self.assertRaisesRegex(RuntimeError,'GATE_NOT_CLOSED'):engine.prepare_closed_hosting(engine.plan)
        snapshot['tickets']=[];engine.prepare_closed_hosting(engine.plan)
        snapshot['generation']=3
        with self.assertRaisesRegex(RuntimeError,'GATE_DRIFT'):engine.up(group)
        engine.compose.assert_not_called()

    def test_closed_hosting_wait_requires_exact_candidate_and_preflight(self):
        engine,group,snapshot=self.closed_engine();engine.prepare_closed_hosting(engine.plan)
        engine.run.side_effect=RuntimeError('not ready')
        with patch.object(st.time,'monotonic',side_effect=[0,181]):
            with self.assertRaisesRegex(RuntimeError,'PREFLIGHT_TIMEOUT'):engine.up(group)
        engine.run.reset_mock();engine.run.side_effect=None
        engine.inventory.return_value[('zoehosting',st.HOSTING[0])]['Image']='wrong'
        with patch.object(st.time,'monotonic',side_effect=[0,181]):
            with self.assertRaisesRegex(RuntimeError,'PREFLIGHT_TIMEOUT'):engine.up(group)
        engine.run.assert_not_called()


    def test_closed_hosting_verification_preserves_config_and_normal_health_checks(self):
        engine,group,snapshot=self.closed_engine()
        engine.keys={'source':'ZOESTORAGE_SOURCE_SECRET=test','hosting':'ZOESTORAGE_HOSTING_SECRET=test'}
        for name in group['names']:
            spec=group['spec']['services'][name]
            row=engine.inventory.return_value[('zoehosting',name)]
            row['HostConfig']=dict(Privileged=False,ReadonlyRootfs=True,CapDrop=['ALL'],SecurityOpt=['no-new-privileges:true'])
            row['Config'].update(User='node',Env=[k+'='+v for k,v in spec['environment'].items()]+
                                 [engine.keys[k] for k in st.client_keys(name)]+(['ZOEHOSTING_DELEGATE_SECRET=test'] if name==st.HOSTING[1] else []))
            row['Mounts']=[dict(Type='bind',Source=v['source'],Destination=v['target'],RW=False) for v in spec['volumes']]
            row['NetworkSettings']=dict(Networks={group['spec']['networks'][n]['name']:{} for n in spec['networks']})
        with self.assertRaisesRegex(RuntimeError,'STORAGE_CONTAINER'):engine.verify(group,True)
        engine.prepare_closed_hosting(engine.plan);engine.verify(group,True)
        self.assertEqual(len([c for c in engine.run.call_args_list if '/preflight' in c.args[0][-1]]),2)
        engine.inventory.return_value[('zoehosting',st.HOSTING[0])]['HostConfig']['Privileged']=True
        with self.assertRaisesRegex(RuntimeError,'STORAGE_CONTAINER'):engine.verify(group,True)
