from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import Mock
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
                item['environment']['ZOEMAIL_RUNTIME_LOGIN']='zoe_mail_tenant_'+key
                if name in ('zoemail','zoemail-archive','zoemail-sync','zoemail-inventory'):
                    item['volumes']=[mount(mail.STORAGE_CREDENTIAL)]
        d[mode]=dict(zoebuild=dict(name='zoebuild-web',networks=net.copy(),services=app),
                     zoeai=dict(name='zoeai',networks=net.copy(),services={n:service('zoeai',digest) for n in st.AI}),
                     tenants={key:dict(name='zoemail-'+key,services=m,networks={})})
    return d


class StorageRelease(TestCase):
    def setUp(self):
        tmp=TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path=Path(tmp.name)/'state'
        self.plan=st.render(fixture())
        self.engine=Mock()
        self.engine.retention.return_value={}

    def step(self,action,evidence=None):
        st.transition(deploy,self.plan,action,self.engine,self.path,evidence)

    def drained(self,action):
        self.step('drain')
        return dict(deploy.read(self.path),action=action,reviewSha256='a'*64,unresolved=0)

    def test_retention_includes_stopped_dependencies_and_reverses_pins(self):
        refs=sorted({g['ref'] for g in [self.plan['gateway'],*self.plan['local'],*self.plan['remote']]})
        images=[{'Id':'sha256:'+format(i,'064x'),'RepoDigests':[ref]} for i,ref in enumerate(refs)]
        extra='sha256:'+'7'*64
        images.append({'Id':extra,'RepoDigests':[st.mail.STORAGE_IMAGE+'8'*64]})
        def inventory(_):
            return images,{extra}
        current=st.reconcile(deploy,self.plan,True,inventory)
        self.assertEqual(current[st.GATE]['protectedExtras'],[extra])
        previous=st.reconcile(deploy,self.plan,False,inventory)
        self.assertEqual(previous['zoebuild-web']['refs'],current['zoebuild-web']['refs'][::-1])
        images.pop(0)
        with self.assertRaises(RuntimeError):
            st.reconcile(deploy,self.plan,True,inventory)

    def test_scope(self):
        for g in self.plan['remote']:
            for name in g['names']:
                s=g['spec']['services'][name]
                self.assertFalse(s['volumes'])
                self.assertEqual(s['environment']['ZOESTORAGE_INTERNAL_URL'],st.URL)
        self.assertEqual(len(self.plan['gateway']['spec']['services']['zoestorage']['volumes']),3)
        self.assertTrue(self.plan['local'][1]['spec']['services']['zoebuild']['volumes'])

    def test_drift(self):
        for field,value in [('branch','feature'),('protocol',0),('network','host')]:
            with self.assertRaises(RuntimeError):
                st.render(dict(fixture(),**{field:value}))
        for bad in [dict(image='app:latest'),dict(privileged=True),dict(volumes=[dict(target='/home/node')])]:
            d=fixture()
            d['remote']['zoebuild']['services']['zoebuild'].update(bad)
            with self.assertRaises(RuntimeError):
                st.render(d)

    def test_recover(self):
        evidence=self.drained('activate')
        self.engine.ready.side_effect=RuntimeError('interrupted')
        with self.assertRaisesRegex(RuntimeError,'interrupted'):
            self.step('activate',evidence)
        self.engine.up.assert_called_once_with(self.plan['gateway'])
        with self.assertRaisesRegex(RuntimeError,'DRAIN'):
            self.step('activate',evidence)
        self.engine.ready.side_effect=None
        new=self.drained('activate')
        with self.assertRaisesRegex(RuntimeError,'REVIEW'):
            self.step('activate',evidence)
        self.step('activate',new)
        self.assertEqual(deploy.read(self.path)['phase'],'remote')
        self.engine.reset_mock()
        self.step('rollback',self.drained('rollback'))
        self.assertEqual([c.args[0] for c in self.engine.up.call_args_list],self.plan['local'])
        self.assertEqual(deploy.read(self.path)['phase'],'local')

    def test_uncertain_or_changed(self):
        evidence=self.drained('activate')
        with self.assertRaisesRegex(RuntimeError,'REVIEW'):
            self.step('activate',dict(evidence,unresolved=1))
        self.plan['host']='other'
        with self.assertRaisesRegex(RuntimeError,'UNRECONCILED'):
            self.step('activate',evidence)
        self.engine.up.assert_not_called()
