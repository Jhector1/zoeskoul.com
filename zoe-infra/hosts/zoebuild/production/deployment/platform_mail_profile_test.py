"""Combined Storage transition preserves the first workspace enrollment shape."""
from unittest import TestCase
import copy
import mail_release as mail
import platform_writer_fence as writers
import platform_ingress as ingress
import storage_release as storage
from storage_release_test import fixture, qualify


class WorkspaceProfileTests(TestCase):
    def setUp(self):
        self.doc=fixture()
        self.doc['cluster']=self.doc['mail']['cluster']=writers.database.SYSTEM
        self.t=self.doc['mail']['tenants'][0]
        self.t.update(features=['workspace','marketing','projection'],sites={},deploymentProfile=mail.WORKSPACE_PROFILE)
        self.key=mail.route(self.t)
        for mode in ('local','remote'):
            spec=self.doc[mode]['tenants'][self.key]
            for name,row in spec['services'].items():
                if name.startswith('zoemail'):
                    row['environment']['ZOEMAIL_LANE']=name.removeprefix('zoemail-') if name!='zoemail' else ''
                    row['environment'].update({'ZOEMAIL_'+k:'1' for k in mail.WORKSPACE_DISABLED})
            mail.workspace_spec(spec,self.t)

    def test_explicit_combined_scope_only(self):
        with self.assertRaisesRegex(RuntimeError,'TENANT_FIELDS'):mail.validate(self.doc['mail'])
        mail.validate(self.doc['mail'],allow_workspace=True)
        self.assertEqual(set(mail.active(self.t)),set(mail.WORKSPACE_LANES))
        self.assertEqual(ingress.scope(self.doc['mail']),ingress.REQUIRED|ingress.OPTIONAL)

    def test_no_extra_worker_or_dispatch(self):
        p=storage.render(qualify(self.doc))
        for mode in ('local','remote'):
            g=next(g for g in p[mode] if g['spec']['name']=='zoemail-'+self.key)
            self.assertEqual(set(g['names']),{'zoemail','zoemail-archive','zoemail-projection'})
            self.assertEqual(set(g['spec']['services']),set(mail.WORKSPACE_LANES))
            for n in g['names']:
                env=g['spec']['services'][n]['environment']
                self.assertTrue(all(env['ZOEMAIL_'+k]=='0' for k in mail.WORKSPACE_DISABLED))
        roster,retained=writers.roster(self.doc['mail'])
        self.assertIn('zoemail-'+self.key+'-zoemail-projection-1',roster)
        self.assertNotIn('zoemail-'+self.key+'-zoemail-dns-1',roster)
        self.assertIn('zoemail-'+self.key+'-listmonk-1',retained)
        self.assertEqual(set(writers.shutdown_order(self.doc['mail'])),roster)

    def test_profile_cannot_grant_additional_capability(self):
        for change in ({'features':['workspace','marketing','projection','mailbox']},
                       {'suspended':True},{'projects':['a','b']},{'deploymentProfile':'unknown'}):
            m=copy.deepcopy(self.doc['mail']);m['tenants'][0].update(change)
            with self.assertRaisesRegex(RuntimeError,'MAIL_FIRST_WORKSPACE_SCOPE'):
                mail.validate(m,allow_workspace=True)

    def test_extra_lane_rejected(self):
        spec=copy.deepcopy(self.doc['remote']['tenants'][self.key])
        spec['services']['zoemail-dns']=copy.deepcopy(spec['services']['zoemail'])
        with self.assertRaisesRegex(RuntimeError,'LANE_DRIFT'):
            mail.remote_storage_plan(spec,self.t,self.doc['namespace'])

    def test_ordinary_marketing_roster_unmodified(self):
        t=copy.deepcopy(self.t);del t['deploymentProfile']
        self.assertIn('zoemail-dns',mail.active(t))

    def test_combined_render_rejects_enabled_dispatch(self):
        self.doc['remote']['tenants'][self.key]['services']['zoemail']['environment']['ZOEMAIL_SEND_ENABLED']='1'
        with self.assertRaisesRegex(RuntimeError,'STORAGE_MAIL_WORKSPACE_DRIFT'):
            storage.render(qualify(self.doc))
