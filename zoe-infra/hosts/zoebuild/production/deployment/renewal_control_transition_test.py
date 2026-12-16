"""Local transaction sequencing fixtures; no SSH, Docker or production writes."""
import base64,copy,pathlib,struct,tempfile,unittest
from types import SimpleNamespace
from unittest.mock import patch,Mock
import renewal_control_transition as t

OLD='/opt/zoebuild-hosting-'+'a'*16
NEW='/opt/zoebuild-hosting-'+'b'*16

def key(byte):return base64.b64encode(struct.pack('>I',11)+b'ssh-ed25519'+struct.pack('>I',32)+byte*32).decode()
GENERAL=key(b'a');PUBLIC='ssh-ed25519 '+key(b'b')+' zoebuild-hosted-renewal'
ORIGINAL=f'# retained\nrestrict,command="/usr/bin/python3 -B {OLD}/{t.CONTROL} --ssh" ssh-ed25519 {GENERAL} worker\n'.encode()

class Transition(unittest.TestCase):
    def test_scoped_key_delta(self):
        out=t.candidate_keys(ORIGINAL,OLD,NEW,PUBLIC)
        self.assertEqual(out.count(b'--ssh-renewal"'),1);self.assertEqual(out.count(b'--ssh"'),1);self.assertNotIn(OLD.encode(),out);self.assertTrue(out.startswith(b'# retained\n'));self.assertIn(GENERAL.encode(),out)
        for original,public in ((ORIGINAL,PUBLIC.replace(key(b'b'),GENERAL)),(ORIGINAL,PUBLIC+' extra'),(ORIGINAL,b'bad'),(ORIGINAL.replace(b'restrict,',b''),PUBLIC),(ORIGINAL+ORIGINAL,PUBLIC),(ORIGINAL,PUBLIC.replace(key(b'b'),'AAAA'))):
            with self.assertRaises((RuntimeError,ValueError)):t.candidate_keys(original,OLD,NEW,public)
    def test_live_source_restriction_preserved(self):
        prefix=b'from="45.137.194.202",'
        original=ORIGINAL.replace(b'restrict,',prefix+b'restrict,',1)
        expected=original.replace(OLD.encode(),NEW.encode(),1)
        self.assertEqual(t.initial_key_rewrite(original,OLD,NEW),expected)
        out=t.candidate_keys(original,OLD,NEW,PUBLIC)
        self.assertTrue(out.startswith(expected));self.assertEqual(out.count(prefix),1)
        self.assertEqual(t.h.rewrite_control_keys(out,NEW,OLD).splitlines(keepends=True)[:2],original.splitlines(keepends=True))
        for invalid in (b'from="*",',b'from="45.137.194.202/24",',b'from="45.137.194.202,1.2.3.4",',b'from="999.137.194.202",',b'from="45.137.194.202",agent-forwarding,',b'from="45.137.194.202",from="1.2.3.4",'):
            with self.assertRaisesRegex(RuntimeError,'HOSTING_UPGRADE_SSH_SCOPE'):
                t.initial_key_rewrite(original.replace(prefix,invalid),OLD,NEW)
        with self.assertRaisesRegex(RuntimeError,'HOSTING_UPGRADE_SSH_SCOPE'):
            t.h.rewrite_control_keys(out.replace(b'\nrestrict,',b'\n'+prefix+b'restrict,'),NEW,OLD)
        with self.assertRaisesRegex(RuntimeError,'RENEWAL_CONTROL_EXISTING_KEY_SCOPE'):
            t.initial_key_rewrite(out,NEW,OLD)
    def test_snapshot_only_authorized_key_changes(self):
        auth=pathlib.Path('/home/fixture/.ssh/authorized_keys');expected={'active':{'p':{}},'containers':{'c':['image','start',True,0,{}]},'configSha256':{str(auth):'old','unit':'unit'},'gatewayProcessSha256':'same'}
        candidate=copy.deepcopy(expected);candidate['configSha256'][str(auth)]='new';t.retained_equal(expected,candidate,auth,'new')
        for k,v in (('active',{}),('containers',{}),('gatewayProcessSha256','changed'),('configSha256',{str(auth):'new','unit':'changed'})):
            with self.assertRaisesRegex(RuntimeError,'RETAINED_DRIFT'):t.retained_equal(expected,{**candidate,k:v},auth,'new')
    def test_journalled_sequence_and_protocol_denial(self):
        for denied in (False,True):
            with self.subTest(denied=denied),tempfile.TemporaryDirectory() as tmp:
                root=pathlib.Path(tmp);auth=root/'authorized_keys';auth.write_bytes(ORIGINAL)
                replacement=t.candidate_keys(ORIGINAL,OLD,NEW,PUBLIC);expected={'controller':OLD,'controllerPins':{'controller/'+t.CONTROL:'c'*64},'active':{'fixture':{}},'configSha256':{str(auth):t.sha(ORIGINAL)},'gatewayProcessSha256':'retained','containers':{'runtime':['same']}}
                plan={'expected':expected,'bundle_sha256':'d'*64,'public_key':PUBLIC,'new_controller':NEW,'authorized_keys':str(auth),'old_auth_sha256':t.sha(ORIGINAL),'new_auth_sha256':t.sha(replacement)}
                p=SimpleNamespace(pw_uid=123,pw_name='fixture',pw_dir=tmp);events=[]
                def snapshot(*args,**kw):return {**expected,'configSha256':{str(auth):t.sha(auth.read_bytes())}}
                def replace(path,old,new,owners):self.assertEqual(path.read_bytes(),old);path.write_bytes(new);events.append('replace')
                def protocol():
                    events.append('protocol')
                    if denied:raise RuntimeError('fixture-protocol-denied')
                def record(phase,meta):events.append(phase)
                with patch.object(t,'prepare',return_value=plan),patch.object(t.a,'safe_root'),patch.object(t.a,'rootless',return_value=(p,[])),patch.object(t.h,'install_controller',side_effect=lambda *x:events.append('install')),patch.object(t.h,'bundle_files',return_value={}),patch.object(t.h,'retained_platform_snapshot',side_effect=snapshot),patch.object(t.h,'replace_exact',side_effect=replace),patch.object(t,'fresh_grants',return_value={}),patch.object(t,'owner_is_worker',return_value=True),patch.object(t,'mode_exact',side_effect=lambda *x:events.append('revoke')),patch.object(t,'old_processes_drained',side_effect=lambda *x:events.append('drain')):
                    if denied:
                        with self.assertRaisesRegex(RuntimeError,'fixture-protocol-denied'):t.apply(None,{},plan,None,{},root,lambda:None,protocol,record)
                        self.assertNotIn('revoke',events);self.assertEqual(t.engine.read(root/'occupied-renewal-control/journal.json')['phase'],'keys-selected')
                    else:
                        proof=t.apply(None,{},plan,None,{},root,lambda:None,protocol,record);self.assertEqual(proof['owner'],'worker');self.assertFalse(proof['activation_authorized']);self.assertFalse(proof['gateway_replaced']);self.assertFalse(proof['customer_containers_replaced'])
                        self.assertLess(events.index('occupied-control-install-intent'),events.index('install'));self.assertLess(events.index('occupied-control-keys-intent'),events.index('replace'));self.assertLess(events.index('protocol'),events.index('revoke'));self.assertLess(events.index('revoke'),events.index('drain'))
                        self.assertEqual(t.engine.read(root/'occupied-renewal-control/journal.json')['phase'],'enrolled-worker-retained')
                    self.assertEqual((root/'occupied-renewal-control/original-authorized-keys').read_bytes(),ORIGINAL)
                    with self.assertRaisesRegex(RuntimeError,'PRIOR_ATTEMPT_RECONCILE|KEY_DRIFT'):t.apply(None,{},plan,None,{},root,lambda:None,protocol,record)
                    with patch.object(t.h,'safe_file',return_value=SimpleNamespace(st_mode=0o600 if not denied else 0o644)):
                        t.rollback(None,{},plan,root,lambda:None,record)
                    self.assertEqual(auth.read_bytes(),ORIGINAL);self.assertEqual(t.engine.read(root/'occupied-renewal-control/journal.json')['phase'],'rolled-back')

if __name__=='__main__':unittest.main(verbosity=2)
