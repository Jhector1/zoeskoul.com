"""Recovery regressions; fixture files, real payload import, mocked host mutations."""
import secrets,contextlib,copy,hashlib,io,json,os,pathlib,socket,subprocess,sys,tempfile,types,unittest,zipfile
from unittest.mock import Mock,patch
import routine_forward_recovery as fr
import forward_gateway_reconcile as r
import renewal_gateway_transition as gateway
import renewal_coordinator as renewal
import application_update_activation as tx
P=pathlib.Path
RID='1'*64;ORIGINAL='2'*64;CURRENT='3'*64

def put(path,value):
    path.write_text(json.dumps(value));path.chmod(0o600)

class Reconcile(unittest.TestCase):
    def test_exact_live_tail_and_drift(self):
        old={'status':'blocked','phase':'replace','error':'GATEWAY_REUSEPORT_SELECTOR_UNAVAILABLE','events':[{'event':n,'details':{},'time':'old'} for n in fr.INFRA_EVENTS]}
        links={'archive_sha256':'a'*64,'gateway_journal_sha256':'b'*64}
        current={**old,'events':old['events']+[{'event':n,'details':links if i==0 else {},'time':'new'} for i,n in enumerate(r.TAIL)]}
        self.assertEqual(r.exact_history(current,old,fr.INFRA_EVENTS),links)
        for edit in (lambda v:v.update(error='RuntimeError'),lambda v:v['events'].pop(),lambda v:v['events'][0].update(time='drift'),lambda v:v['events'][-1]['details'].update(unexpected=True),lambda v:v['events'][-3]['details'].update(archive_sha256='bad'),lambda v:v.update(containers={})):
            bad=copy.deepcopy(current);edit(bad)
            with self.assertRaises(RuntimeError):r.exact_history(bad,old,fr.INFRA_EVENTS)

    def test_exact_contained_attempt_and_package(self):
        with tempfile.TemporaryDirectory() as temp:
            d=P(temp);buf=io.BytesIO()
            with zipfile.ZipFile(buf,'w') as z:
                for n in r.PRIOR_FILES:z.writestr(n,b'fixture')
            raw=buf.getvalue();pin=r.sha(raw);code=d/('routine-forward-code-'+pin);code.mkdir(mode=0o700)
            (code/'package.zip').write_bytes(raw)
            for n in r.PRIOR_FILES:(code/n).write_bytes(b'fixture')
            journal=d/('routine-forward-recovery-'+pin+'.json');quiesce=d/('routine-forward-quiesce-'+pin+'.json')
            failed={'schema':1,'run_id':RID,'original_tool_sha256':ORIGINAL,'role':'infra','recovery_tool_sha256':pin,'status':'blocked','error':'GATEWAY_CANDIDATE_NOT_READY','events':[]}
            transition={'temporary_unit_sha256':'d'*64};receipt={'schema':1,'run_id':RID,'attempt_sha256':pin,'temporary_unit_sha256':'d'*64,'status':'passed','time':'fixture'}
            put(journal,failed);put(quiesce,receipt);co=Mock();co.unit_active.return_value=False
            call=lambda:r.previous_attempt(d,{'run_id':RID},ORIGINAL,transition,co,lambda *args:None,CURRENT)
            self.assertEqual(call()['attempt_sha256'],pin)
            active=d/('routine-forward-recovery-'+CURRENT+'.json');now={**failed,'recovery_tool_sha256':CURRENT,'status':'running'};put(active,now);self.assertEqual(call()['quiesce_sha256'],r.sha(quiesce.read_bytes()))
            for val in ('intent','blocked'):
                put(quiesce,{**receipt,'status':val})
                with self.assertRaisesRegex(RuntimeError,'QUIESCE_RECEIPT'):call()
            put(quiesce,receipt)
            put(active,{**now,'status':'blocked'})
            with self.assertRaisesRegex(RuntimeError,'CURRENT_ATTEMPT'):call()
            put(active,now);co.unit_active.return_value=True
            with self.assertRaisesRegex(RuntimeError,'ATTEMPT_STATE'):call()
            co.unit_active.return_value=False;(code/r.PRIOR_FILES[0]).write_bytes(b'drift')
            with self.assertRaisesRegex(RuntimeError,'PACKAGE_DRIFT'):call()

    def test_corrected_gateway_is_exact_single_file_delta(self):
        raw=(P(__file__).resolve().parent/'recovery-evidence/production_gateway.437866a7.py').read_bytes()
        pins={f'controller/file{i}.py':f'{i:064x}' for i in range(13)};pins['controller/production_gateway.py']=r.PREVIOUS_GATEWAY_SHA
        corrected=r.corrected_pins(pins,raw)
        self.assertEqual({n for n in corrected if corrected[n]!=pins[n]},{'controller/production_gateway.py'})
        self.assertNotEqual(renewal.controller_path(pins),renewal.controller_path(corrected))
        for bad in (raw+b'\n',b'other'):
            with self.assertRaisesRegex(RuntimeError,'SOURCE_REVIEW'):r.corrected_pins(pins,bad)
        with self.assertRaisesRegex(RuntimeError,'SOURCE_REVIEW'):r.corrected_pins(corrected,raw)

    def test_recovered_proof_requires_package_and_separate_control(self):
        pins={f'controller/file{i}.py':f'{i:064x}' for i in range(13)};pins['controller/production_gateway.py']=r.PREVIOUS_GATEWAY_SHA
        policy={'compatibility':{'candidate':pins}};enrolled=renewal.candidate_control(policy);expected={'active':{}};before={'fixture':'before'}
        receipt={'schema':1,'before':before,'after':{},'process':{},'candidate_unit_sha256':'x','customer_containers_replaced':False,'recovery_gateway_sha256':r.CORRECTED_GATEWAY_SHA}
        handoff={'phase':'independent-proved','owner':{'owner':'independent'},'plan':{'expected':expected,'new_controller':str(enrolled),'controller_pins':pins,'new_auth_sha256':'k'},'control':{'retained':before},'gateway':receipt}
        doc={'release':{},'evidence':{'retained_hosting':expected,'gateway_transition_preflight':{}}};newpins={**pins,'controller/production_gateway.py':r.CORRECTED_GATEWAY_SHA}
        with patch.object(renewal.owner,'marker',return_value=b'independent\n'),patch.object(renewal,'settings',return_value=policy),patch.object(renewal.a,'rootless',return_value=(Mock(),[])),patch.object(gateway,'proof',return_value={'verified':True}) as proof,patch.object(renewal,'existing_infra') as existing,patch.object(renewal,'RECOVERY_GATEWAY_SHA256',None,create=True):
            with self.assertRaisesRegex(RuntimeError,'RECOVERED_GATEWAY_AUTHORITY'):renewal.retained_proof(Mock(),{},doc,handoff)
            renewal.RECOVERY_GATEWAY_SHA256=r.CORRECTED_GATEWAY_SHA
            renewal.retained_proof(Mock(),{},doc,handoff)
            self.assertEqual(proof.call_args.kwargs['renewal_control'],enrolled);self.assertEqual(proof.call_args.args[4],newpins);self.assertEqual(proof.call_args.args[5],renewal.controller_path(newpins));self.assertEqual(existing.call_args.kwargs['reviewed_gateway'],newpins)
            bad=copy.deepcopy(handoff);bad['gateway']['before']={}
            with self.assertRaisesRegex(RuntimeError,'RECOVERED_GATEWAY_AUTHORITY'):renewal.retained_proof(Mock(),{},doc,bad)

    def test_peer_protocol_only_status_and_open(self):
        # Use the real ordinary request validator and endpoint with host ops mocked.
        scope={'run_id':RID};v={'status':'ready','forward_recovery':{'tool_sha256':CURRENT},'renewal_handoff':{'gateway':{'recovery_gateway_sha256':r.CORRECTED_GATEWAY_SHA}}}
        realraw=(P(__file__).resolve().parent/'recovery-evidence/production_gateway.437866a7.py').read_bytes()
        c=Mock();co=Mock();co.unit_active.return_value=False;engine=Mock();ctx=(P('/fixture'),{}, {},{},'infra',scope,{})
        t=Mock();t.routine_modules.return_value=(engine,c,co,None,None,None);t.routine_state.return_value=v;t.routine_validate_request.side_effect=tx.routine_validate_request;t.routine_unit.side_effect=tx.routine_unit
        def endpoint(d,m,cfg,pins,role,s,doc,q):
            if q['operation']=='routine-submit':t.routine_submit(d,s,role,q['phase'],v)
            return {'scope':s,'nonce':q['nonce'],'status':'submitted' if q['operation']=='routine-submit' else 'ready','active':q['operation']=='routine-submit','phase_ready':q['operation']=='routine-status'}
        t.routine_transaction_endpoint.side_effect=endpoint
        class Input:
            def __init__(self,raw):self.buffer=io.BytesIO(raw)
        with tempfile.TemporaryDirectory() as tmp,patch.object(fr,'context',return_value=(t,gateway,ctx)),patch.object(fr,'state',return_value={'status':'passed'}),patch.object(fr,'PACKAGE_GATEWAY',realraw),patch.object(engine,'lock',side_effect=lambda *x:os.open(P(tmp)/'lock',os.O_CREAT|os.O_RDWR,0o600)):
            def call(op,phase):
                q=tx.routine_request(scope,'a'*64,op,phase);output=io.StringIO()
                with patch.object(sys,'stdin',Input(json.dumps(q).encode()+b'\n')),contextlib.redirect_stdout(output):fr.recovered_peer(RID,ORIGINAL,CURRENT,'peer-endpoint')
                return json.loads(output.getvalue())
            self.assertEqual(call('routine-status',None)['status'],'ready');co.command.assert_not_called()
            for phase in ('replace','restore','fence','restore-open'):
                with self.assertRaisesRegex(RuntimeError,'PEER_PHASE'):call('routine-submit',phase)
            self.assertEqual(call('routine-submit','open')['status'],'submitted');co.command.assert_called_once();argv=co.command.call_args.args[0];self.assertEqual(argv[-5:],[RID,ORIGINAL,CURRENT,'infra','open-run']);self.assertIn('--unit='+tx.routine_unit(scope,'infra','open'),argv)
            v.update(status='submitted',phase='open',prior='ready');fr.recovered_peer(RID,ORIGINAL,CURRENT,'open-run');t.routine_transaction_entry.assert_called_once_with('transaction-run','open')
            v.update(phase='replace')
            with self.assertRaisesRegex(RuntimeError,'OPEN_STATE'):fr.recovered_peer(RID,ORIGINAL,CURRENT,'open-run')

    def test_assembled_readonly_payload_and_inventory(self):
        # Execute the actual prefix of the remote payload in isolated mode.
        # Only the production path and final live checks are replaced by fixtures.
        # All ZIP verification, import ordering and bind_review execute unchanged.
        if os.geteuid()!=0:self.skipTest('root-owned fixture requires isolated Linux root')
        raw=fr.source_package();pin=r.sha(raw)
        with tempfile.TemporaryDirectory() as tmp:
            base=P(tmp)/'state';base.mkdir(mode=0o700);(base/'runs').mkdir(mode=0o700);d=base/'runs'/RID;d.mkdir(mode=0o700)
            # Copy authenticated dependency files exactly from the exported tree.
            dependencies=('activation.py','coordinator_peer.py','renewal_control_transition.py','renewal_owner_transition.py','renewal_web_proof.py','deploy.py','hosting_upgrade.py','renewal_enrollment.py','renewal_gateway_transition.py','renewal_coordinator.py','application_update_activation.py','checks.py','application_update.py','catalog.py','runner_admission.py','cutover_coordinator.py','cutover_operations.py','migration_authority.py','rehearsal.py','pre_migration_recovery.py')
            buf=io.BytesIO();root=P(__file__).parent
            with zipfile.ZipFile(buf,'w') as z:
                for name in dependencies:z.write(root/name,name)
            originalraw=buf.getvalue();original=r.sha(originalraw);code=d/('routine-code-'+original);code.mkdir(mode=0o700);(code/'package.zip').write_bytes(originalraw);(code/'package.zip').chmod(0o600)
            with zipfile.ZipFile(io.BytesIO(originalraw)) as z:
                for name in dependencies:(code/name).write_bytes(z.read(name));(code/name).chmod(0o600)
            # Match the SCP transport. Passing the ZIP as a base64 argv entry
            # exceeded Linux MAX_ARG_STRLEN and never tested read_package.
            folder=P('/tmp')/('zb-forward.'+secrets.token_hex(4))
            folder.mkdir(mode=0o700)
            self.addCleanup(folder.rmdir)
            package=folder/'package.zip'
            package.write_bytes(raw)
            package.chmod(0o600)
            self.addCleanup(package.unlink)
            payload=fr.READONLY.replace("pwd.getpwnam('deploy').pw_uid","os.getuid()").split('\nctx=tx.routine_context()',1)[0].replace('/var/lib/zoebuild-deploy',str(base))+"\nassert fr.PACKAGE_PIN==pin and fr.ORIGINAL_TOOL==original and renewal.RECOVERY_GATEWAY_SHA256==hashlib.sha256(z.read('production_gateway.py')).hexdigest();print('ASSEMBLED_REMOTE_PAYLOAD_IMPORT=PASS')"
            result=subprocess.run([sys.executable,'-I','-B','-c',payload,RID,original,pin,'infra',str(package)],capture_output=True,text=True,timeout=10)
            self.assertEqual(result.returncode,0,result.stderr);self.assertIn('ASSEMBLED_REMOTE_PAYLOAD_IMPORT=PASS',result.stdout)
            (code/dependencies[0]).write_bytes(b'drift');result=subprocess.run([sys.executable,'-I','-B','-c',payload,RID,original,pin,'infra',str(package)],capture_output=True,text=True,timeout=10);self.assertNotEqual(result.returncode,0)

if __name__=='__main__':unittest.main(verbosity=2)
