import importlib.util, sys, copy, types, shlex, json, contextlib, io
from unittest.mock import patch
from pathlib import Path
p=Path(__file__).resolve().with_name('paired_refresh_recovery.py')
spec=importlib.util.spec_from_file_location('recovery',p);r=importlib.util.module_from_spec(spec);spec.loader.exec_module(r)
runner='a'*64;editor='b'*64;signer='c'*64
old={'id':'d'*64,'image_id':'sha256:'+'e'*64,'started_at':'old','restart_count':0}
new={'id':'f'*64,'image_id':r.APP.split('@')[1],'started_at':'new','restart_count':0}
cfg={'release':r.RELEASE,'app':r.APP}
base={'zoebuild-runner-runner-1':{'id':runner},'zoebuild-web-zoebuild-1':{'id':editor,'restart_policy':{'Name':'unless-stopped','MaximumRetryCount':0}},'zoebuild-web-zoebuild-ingress-signer-1':{'id':signer}}
doc={'baseline':base,'component_selected':True,'evidence':{'renewal_retained_infra':True,'ingress_enrolled':True,'renewal_retained_web':{'container':old,'domain_mode':'paired'}}}
path='/var/lib/zoebuild-deploy/runner-admission'
infra=[{'id':runner,'path':path,'marker':{'gid':0,'uid':0,'mode':292}},{'id':runner,'path':path},{'id':runner,'zero_samples':3},{'id':runner},{},{'before':'independent','after':'worker','coverage':r.COVERAGE},r.selection('worker',100),{'owner':'worker','coverage':r.COVERAGE},{'before':'worker','after':'independent','coverage':r.COVERAGE},r.selection('independent',200),{'attempted_owner':'independent'},{'owner':'worker'}]
name='zoebuild-web-zoebuild-1'
web=[{}, {'previously_closed':False},{'id':signer},{'id':editor,'name':name,'restart_policy':base[name]['restart_policy']},{'id':editor,'name':name,'exit_code':1},{'phase':'fence'},{'phase':'fence'},{'coverage':r.COVERAGE},{},{'container':old},{'container':old},{},{'id':old['id']},{'image':r.APP},{'container':new},{'container':new}]
for role,events,details,error,phase,want in [('infra',r.INFRA_EVENTS,infra,'ROUTINE_RENEWAL_HANDOFF_REVIEW','fence',200),('web',r.WEB_EVENTS,web,'BrokenPipeError','deploy',new)]:
 v={'schema':1,'role':role,'scope':{'run_id':r.RID},'status':'blocked','prior':'new','phase':phase,'error':error,'events':[{'event':e,'details':d} for e,d in zip(events,details)]}
 if role=='infra':v['renewal_handoff']={'phase':'running'}
 assert r.history(v,role,doc,cfg)==want
 mutations=[lambda x:x['events'].pop(),lambda x:x['events'].reverse(),lambda x:x.update(checkpoint={}),lambda x:x.update(error='wrong'),lambda x:x.update(status='running'),lambda x:x['scope'].update(run_id='0'*64),lambda x:x['events'][-1]['details'].update(extra=True)]
 for mutate in mutations:
  bad=copy.deepcopy(v);mutate(bad)
  try:r.history(bad,role,doc,cfg)
  except RuntimeError:pass
  else:raise AssertionError('accepted invalid history')
 print(role,'exact history + seven negative cases PASS')
for failure in ('none','mismatch','infra','web'):
 calls=[]
 def transport(m,role,cmd,capture=False):
  args=shlex.split(cmd);action=args[-2]
  calls.append((role,action));assert capture
  if failure=='infra' and (role,action)==('infra','restore'):raise RuntimeError('TEST_FAIL')
  if failure=='web' and (role,action)==('web','restore'):raise RuntimeError('TEST_FAIL')
  key='a'*64 if failure!='mismatch' or role=='infra' else 'b'*64
  lines=['PAIRED_REFRESH_EVIDENCE='+json.dumps({'role':role,'run_id':r.RID,'coverage':r.COVERAGE,'key_sha256':key})]
  if action=='restore':lines.append('PAIRED_REFRESH_'+('RUNNER' if role=='infra' else 'EDITOR')+'_RESTORED=PASS')
  return ('\n'.join(lines)+'\n').encode()
 with patch.dict(sys.modules,{'deploy':types.SimpleNamespace(manifest=lambda _: {},status_ssh=transport,ssh=transport)}), contextlib.redirect_stdout(io.StringIO()) as out:
  try:r.local(['release.json','--confirm-restore-original'])
  except RuntimeError:assert failure!='none'
  else:assert failure=='none'
 expected=[('infra','review'),('web','review')]
 if failure!='mismatch':expected.append(('infra','restore'))
 if failure not in ('mismatch','infra'):expected.append(('web','restore'))
 assert calls==expected
 print('mock dispatch',failure,'PASS')
