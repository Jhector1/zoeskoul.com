"""Reviewed V1 migration-tail plan, verified against the live read-only ledger.

This adapter builds the existing routine-update plan; it never performs DDL,
changes service configuration, or authorizes activation. Unknown migration bytes
or a live baseline mismatch require a new review, not a fallback.
"""
import argparse
import collections
import inspect
import json
import os
import pathlib
import re
import shlex
import subprocess

import activation as a
import application_update as app
import application_update_activation as act
import cutover_coordinator as co
import rehearsal

P=pathlib.Path
HERE=P(__file__).resolve().parent
# Reviewed byte identities from the accepted 9077ae579 source tree. Metadata
# below describes these exact migrations, not an arbitrary SQL parser.
PINS={
 '20261214060000_zoebuild_project_file_original_name':'21fe3f5419e51e3960b76881ad400214ab508baf9ebfe2c8eb4c79a2395be434',
 '20261214063000_zoebuild_project_file_organization':'635f9f1acf980754727e26d3420a8094cf58ce72cda267f3d81b2a9d9cfb9f60',
 '20261214070000_zoebuild_project_file_trash':'bcf0aa189da6b5e92c188d14d2293ead6c1fd82f20c3e315083d42df6f61847c',
 '20261214173000_zoebuild_original_media_bigint':'1d2ccffb6421427614cc86e6b10cde97d3339f9f0b3c6ee2b06843e452db5181',
 '20261214180000_zoebuild_multipart_upload_journal':'c94a94889eef382d6464af0cdf7cd58ee005195764f341f84c516ebcc78bd956',
 '20261214190000_zoebuild_multipart_cancel_and_reject':'d156001b235b5fd4cd87feee96edaafc1f5aba346cdeaded3c5af45f580bd85c',
 '20261214200000_zoebuild_original_purge_fence':'cff9979130b1cb3172c97945c4ef52f4ecb3c938db77602ad931ccc226588a51',
 '20261214210000_zoebuild_free_platform_publish':'244aaf512759088f96de8b4e6bc55898216b79ce87105db7f2b327277da2abf6',
 '20261214220000_zoebuild_v1_database_access':'f4e03ab63929c9cf1ca808669e4783bdbab326ec12dc7616a052f2cf6a631352',
 '20261214230000_zoebuild_commercial_policy':'69be8b0d91329c2393a853f0f0f19c699303e57491e096a2e19bdfe39f88317e',
 '20261215010000_zoebuild_custom_domain_lifecycle':'2e71c4435a284e81583dfa4e11eae7f1bc3d1eb31132bf511da466467577bc49',
 '20261215020000_zoebuild_publication_supersession':'2e25c31f4a77ebeaadaf7747fdea3624fe549f17a0ac9cc6f080342f2b74954f',
 '20261215030000_zoebuild_folder_trash':'5cea21aa34156d48a78e198ff875bdd5388516468b518ff14d4013db4dec9c18',
 '20261215150000_zoebuild_custom_domain_pairs':'75919f60107df5f3758b86d6004805c101d6d333085a7d33ab482da86514a06e',
 '20261216134500_zoebuild_production_record_insert_receipt':'91c71ba7ea112a4efc024c7fcc86082614a85d85bffdbc3fd78945b360b30ef0',
 '20261216141000_zoebuild_production_record_rollback_outcome':'be0ee16c89610b0e19b746dd79f63d46e3c8b1f68a82950189f2ac2b67b738d2',
 '20261216142500_zoebuild_production_record_transaction_proof':'926aa534e52b943f0db3d45f514a69eea655144287cc934aa3b7f5ed2b925d78',
 '20261216150000_zoebuild_native_seo_settings':'3a2fccded8d4d230a83974ccc86875dda940686d59d4db88fc9ebceb5c73abb2',
 '20261218110000_reviewed_legacy_subscription_history':'4d5f976af8218ef0132c2a9eea4d191371ec9d775e4483c067dfbe471914d359',
 '20261218233000_product_billing_identity':'13179eae627ccdec3d7814422867f3aeefcc64f48c4baf52b6a7c365022e7180',
 '20261220130000_zoebuild_domain_redirects':'a80e09f93e339d3d876b874f3070e9300f97c652886cb6816faa42d14195c7d5',
}
PURGE_REFERENCES=('CodeProjectRevision','BuildManagedBinaryRevision','ZoeBuildChatMessage','ZoeBuildChatLineage','ZoeBuildAgentCheckpoint','BuildRun','BuildArtifact','BuildArtifactFile','BuildDeployment','BuildHostedPublicationOperation','BuildResource','BuildShopifyMutationReceipt','BuildManagedBinaryUploadIntent','BuildMediaVariant','BuildMediaOptimizationAttempt','BuildMediaGenerationJob','ZoeBuildCandidateCommerceGrant')
COMMERCIAL={'schemaVersion':1,'freeMonthlyCredits':'30','paidOffers':{
 'basic':{'monthlyCredits':'300','nativeStorageBytes':'10737418240','unitAmountMinor':1500},
 'intermediate':{'monthlyCredits':'1000','nativeStorageBytes':'26843545600','unitAmountMinor':3500},
 'advanced':{'monthlyCredits':'3000','nativeStorageBytes':'107374182400','unitAmountMinor':7900}}}


def plan_for(old,new,baseline,release):
    a.need(app.REV.fullmatch(baseline) and app.REV.fullmatch(release) and baseline!=release,'V1_PLAN_SOURCE_IDENTITY')
    a.need(bool(old) and all(new.get(n)==h for n,h in old.items()),'V1_PLAN_BASELINE_MIGRATION_DRIFT')
    names=sorted(set(new)-set(old))
    if not names:return None
    a.need(max(old)<min(names),'V1_PLAN_NOT_APPEND_ONLY')
    a.need(all(PINS.get(n)==new[n] for n in names),'V1_PLAN_UNREVIEWED_MIGRATION')
    added=collections.defaultdict(set);wide=collections.defaultdict(set);created=set();refs=set();altered=set();triggers={};defaults={};steps=[];preserve=set()
    for n in names:
        stamp=n[:14]
        if stamp=='20261214060000':added['BuildMediaAsset'].add('originalFileName')
        elif stamp=='20261214063000':
            added['BuildMediaAsset'].update(('displayName','folderId'));created.add('BuildProjectFileFolder');refs.add('BuildProject')
        elif stamp=='20261214070000':added['BuildMediaAsset'].add('trashedAt')
        elif stamp=='20261214173000':wide['BuildMediaAsset'].add('byteLength')
        elif stamp=='20261214180000':created.update(('BuildMediaMultipartUpload','BuildMediaMultipartPart'));refs.add('BuildMediaAsset')
        elif stamp=='20261214190000':altered.add('BuildMediaMultipartUpload')
        elif stamp=='20261214200000':
            created.add('BuildMediaOriginalPurge');refs.add('BuildProject');fn='zoebuild_original_purge_reference_fence'
            triggers={t:{'zoebuild_media_purge_reference':fn} for t in PURGE_REFERENCES}
            triggers.update(CodeProject={'zoebuild_media_purge_code_head':fn},BuildProject={'zoebuild_media_purge_spec':fn})
        elif stamp=='20261214210000':steps.append({'product':'builder_ai','id':'builder-v1-free-platform-publish-20261214','published_by':'migration:'+stamp,'patch':[{'path':['plans','free','publish'],'value':True},{'path':['plans','free','custom_domain'],'value':False}]})
        elif stamp=='20261214220000':steps.append({'product':'builder_ai','id':'builder-v1-database-access-20261214','published_by':'migration:'+stamp,'patch':[{'path':['plans','free','database'],'value':True},{'path':['plans','basic','database'],'value':True}]})
        elif stamp=='20261214230000':steps.append({'product':'builder_commercial','id':'builder-v1-commercial-20261214','published_by':'migration:'+stamp,'configuration':COMMERCIAL})
        elif stamp=='20261215010000':created.add('BuildCustomDomain');refs.add('BuildProject')
        elif stamp=='20261215020000':added['BuildHostedPublicationOperation'].update(('supersededAt','supersededBy'));refs.add('BuildHostedPublicationOperation')
        elif stamp=='20261215030000':added['BuildProjectFileFolder'].update(('trashRootId','trashedAt'));added['BuildMediaAsset'].add('folderTrashId')
        elif stamp=='20261215150000':added['BuildProject'].add('primaryCustomHostname');defaults['BuildProject']={'redirectCustomDomains':True};altered.add('BuildCustomDomain')
        elif stamp=='20261216134500':created.add('BuildProductionRecordInsertReceipt');refs.add('BuildProject')
        elif stamp=='20261216141000':altered.add('BuildProductionRecordInsertReceipt')
        elif stamp=='20261216142500':added['BuildProductionRecordInsertReceipt'].update(('recoveryBinding','transactionProof'));altered.add('BuildProductionRecordInsertReceipt')
        elif stamp=='20261216150000':added['BuildProject'].add('seoSettings')
        elif stamp=='20261218110000':
            created.add('PlatformSubscriptionHistoryReview');refs.add('Subscription')
            preserve.update(('User','StripeEvent','PlatformBuilderPeriodPayment','PlatformBuilderCatalogPriceBinding'))
        elif stamp=='20261218233000':
            created.update(('PlatformBillingIdentity','PlatformProductCheckoutReservation'));refs.add('User')
            preserve.update(('Subscription','StripeEvent','PlatformBuilderPeriodPayment','PlatformBuilderCatalogPriceBinding','AiCreditWallet','AiCreditLot','AiCreditLedgerEntry','PlatformResourceAccount','PlatformResourceGrant'))
        elif stamp=='20261220130000':added['BuildProject'].add('domainRedirects')
        else:raise RuntimeError('V1_PLAN_METADATA_MISSING')
    # A table created in this same migration tail has no pre-existing rows or
    # columns. Its final shape is supplied by the pinned SQL, and verified as
    # a newly empty table by the existing rehearsal engine.
    plan={'schema':3,'baseline_revision':baseline,'release':release,
        'baseline_inventory_sha256':a.sha(a.canonical(old)),'candidate_inventory_sha256':a.sha(a.canonical(new)),
        'pending':[{'name':n,'sha256':new[n]} for n in names],
        'added_columns':{t:sorted(v) for t,v in added.items() if t not in created},
        'created_tables':sorted(created),'reference_tables':sorted(refs-created),
        'widened_columns':{t:sorted(v) for t,v in wide.items()},'created_triggers':triggers,
        'policy_transitions':steps,'preserve_tables':sorted(preserve-created),
        'defaulted_boolean_columns':defaults,'altered_tables':sorted(altered-created)}
    app.migration_plan(plan,release);app.validate_migration_inventories(plan,old,new)
    return plan


REMOTE=r'''
import collections,json,os,re,socket,subprocess,sys
D=['/usr/bin/docker','--host','unix:///var/run/docker.sock']
def need(ok,msg):
    if not ok:raise RuntimeError(msg)
def read(args,timeout=30):
    return subprocess.check_output(D+args,stdin=subprocess.DEVNULL,stderr=subprocess.DEVNULL,text=True,timeout=timeout).strip()
def one(kind,name):
    rows=json.loads(read([kind,'inspect',name]));need(isinstance(rows,list) and len(rows)==1,'V1_PLAN_CONTAINER_CARDINALITY');return rows[0]
def snapshots(names,baseline):
    result={}
    for name,project,service in names:
        row=one('container',name);labels=row['Config']['Labels'];state=row['State'];im=one('image',row['Image'])
        need(row['Name']=='/'+name and state['Running'] and labels['com.docker.compose.project']==project and labels['com.docker.compose.service']==service and im['Id']==row['Image'] and im['Config']['Labels']['org.opencontainers.image.revision']==baseline,'V1_PLAN_LIVE_APPLICATION_REVISION_DRIFT')
        result[name]=[row['Id'],row['Image'],state['StartedAt'],row['RestartCount']]
    return result
def main(host,cluster,baseline,names,expected,pending,sql):
    need(os.geteuid()==0 and socket.gethostname()==host,'V1_PLAN_WEB_HOST_IDENTITY')
    names=json.loads(names);expected=json.loads(expected);pending=json.loads(pending)
    before=snapshots(names,baseline)
    lines=read(['exec','-u','postgres','zoeskoul-postgres17','psql','-X','-w','-Atq','-v','ON_ERROR_STOP=1','-d','zoeskoul','-c',sql],60).splitlines()
    need(len(lines)==4,'V1_PLAN_LEDGER_OUTPUT');identity=json.loads(lines[0]);rows=json.loads(lines[2]);counts=json.loads(lines[3])
    need(identity=={'db':'zoeskoul','major':17,'system_id':cluster,'primary':True} and lines[1]=='on','V1_PLAN_PLATFORM_DB_IDENTITY')
    need(set(counts)=={'queued_runs','running_runs','pending_publications','active_hosted_selections','checkpoints','inflight_media','inflight_deployments','inflight_fly'} and all(type(v) is int and v>=0 for v in counts.values()),'V1_PLAN_WORKLOAD_COUNTS')
    need(before==snapshots(names,baseline),'V1_PLAN_LIVE_SERVICE_DRIFT')
    print('V1_RELEASE_LIVE_WORKLOADS='+json.dumps(counts,sort_keys=True),flush=True)
    # Compare the actual applied prefix before comparing it with the running
    # image's history, so a DB-ahead condition is distinguishable from unknown
    # SQL or an unfinished migration. Only migration names/counts are public.
    need(isinstance(rows,list) and all(isinstance(r,dict) and set(r)=={'name','sha','state'} for r in rows),'V1_PLAN_LEDGER_ROWS')
    actual=sorted(set(expected)-{r['name'] for r in rows if r['state']=='applied'})
    ledger=ledger_compare(expected,rows,actual)
    if actual!=pending:
        print('V1_RELEASE_LIVE_LEDGER_DRIFT='+json.dumps({'expected_pending':pending,'actual_pending':actual},sort_keys=True),flush=True)
        raise RuntimeError('V1_PLAN_LIVE_LEDGER_DRIFT')
    print('V1_RELEASE_LIVE_READINESS='+json.dumps({'baseline':baseline,'ledger':ledger,'workloads':counts},sort_keys=True,separators=(',',':')),flush=True)
    print('V1_RELEASE_LIVE_READ_ONLY=PASS NO_PRODUCTION_MUTATIONS=YES',flush=True)
'''


def live_review(engine,m,baseline,expected,pending):
    # Reuse canonical ledger comparison and workload query, do not implement a
    # second ledger checker. The transport does not return credentials or rows.
    import baseline_inventory
    sql="BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SET LOCAL statement_timeout='20s'; SET LOCAL lock_timeout='3s'; "+rehearsal.IDENT+"; SELECT current_setting('transaction_read_only'); "+rehearsal.LEDGER+"; "+co.WORKLOAD_SQL+"; ROLLBACK;"
    source=REMOTE+'\n'+inspect.getsource(a.ledger_compare)+"\ntry:main(*sys.argv[1:])\nexcept Exception as e:\n print('V1_RELEASE_LIVE_BLOCKED='+(str(e) if isinstance(e,RuntimeError) and re.fullmatch('[A-Z0-9_]+',str(e)) else type(e).__name__),file=sys.stderr,flush=True);sys.exit(1)\n"
    args=(m['HOSTS']['web'][1],m['PLATFORM_SYSTEM_ID'],baseline,json.dumps(baseline_inventory.project_services(m)),json.dumps(expected,separators=(',',':')),json.dumps(pending),sql)
    command='sudo /usr/bin/python3 -I -B -c '+shlex.quote(source)+' '+' '.join(shlex.quote(v) for v in args)
    a.need(len(command.encode())<120000,'V1_PLAN_TRANSPORT_SIZE')
    raw=engine.status_ssh(m,'web',command,capture=True)
    rows=[line[len('V1_RELEASE_LIVE_READINESS='):] for line in raw.decode().splitlines() if line.startswith('V1_RELEASE_LIVE_READINESS=')]
    a.need(len(rows)==1,'V1_PLAN_LIVE_PROOF_MISSING');report=json.loads(rows[0])
    a.need(set(report)=={'baseline','ledger','workloads'} and report['baseline']==baseline and report['ledger']=={'applied':len(expected)-len(pending),'pending':[{'name':n,'sha256':expected[n]} for n in pending]} and set(report['workloads'])==act.COUNTS and all(type(v) is int and v>=0 for v in report['workloads'].values()),'V1_PLAN_LIVE_PROOF_INVALID')
    return report


def main(engine,argv):
    parser=argparse.ArgumentParser(prog='deploy.sh v1-release-plan')
    parser.add_argument('manifest',type=P);parser.add_argument('--baseline-revision',required=True);parser.add_argument('--release-sha',required=True);parser.add_argument('--output',type=P)
    parser.add_argument('--status-only',action='store_true',help='read the live ledger and workloads against the committed revision; do not create a migration plan')
    n=parser.parse_args(argv);root=HERE.parents[4]
    a.need(n.status_only==(n.output is None),'V1_PLAN_OUTPUT_SCOPE')
    a.need(app.REV.fullmatch(n.baseline_revision) and app.REV.fullmatch(n.release_sha),'V1_PLAN_SOURCE_FORMAT')
    head=subprocess.check_output(['git','rev-parse','HEAD'],cwd=root,text=True).strip()
    if head!=n.release_sha:
        subprocess.run(['git','merge-base','--is-ancestor',n.release_sha,head],cwd=root,check=True)
        changed=set(subprocess.check_output(['git','diff','--no-renames','--name-only',n.release_sha,head],cwd=root,text=True).splitlines())
        allowed={'zoe-infra/hosts/zoebuild/production/deployment/'+name for name in ('release_build.py','release_build_test.py','v1_release_plan.py')}
        a.need(changed<=allowed,'V1_PLAN_SOURCE_REVISION')
    a.need(n.status_only or not subprocess.check_output(['git','status','--porcelain'],cwd=root),'V1_PLAN_SOURCE_NOT_CLEAN')
    subprocess.run(['git','merge-base','--is-ancestor',n.baseline_revision,n.release_sha],cwd=root,check=True)
    old=app.git_migration_inventory(root,n.baseline_revision);new=app.git_migration_inventory(root,n.release_sha);plan=plan_for(old,new,n.baseline_revision,n.release_sha)
    pending=[p['name'] for p in plan['pending']] if plan else []
    report=live_review(engine,engine.manifest(n.manifest.resolve()),n.baseline_revision,new,pending)
    if n.status_only:
        print('V1_RELEASE_STATUS_COMMITTED_SOURCE='+n.release_sha,flush=True)
        print('V1_RELEASE_STATUS=PASS MIGRATION_PLAN_CREATED=NO WORKING_TREE_ACCEPTED=NO ACTIVATION_AUTHORIZED=NO',flush=True)
        return
    if plan:
        # Never overwrite an operator-reviewed plan. This file is not a receipt
        # or authorization; staging independently validates every identity.
        with n.output.open('x',encoding='utf-8') as f:json.dump(plan,f,sort_keys=True,indent=2);f.write('\n')
        print('V1_MIGRATION_PLAN='+str(n.output),flush=True)
        print('V1_MIGRATION_PLAN_SHA256='+a.sha(n.output.read_bytes()),flush=True)
    else:print('V1_MIGRATION_PLAN_NOT_REQUIRED=YES',flush=True)
    counts=report['workloads'];busy={k:v for k,v in counts.items() if k!='checkpoints' and v}
    print('V1_WORKLOAD_BLOCKERS='+json.dumps(busy,sort_keys=True),flush=True)
    if counts['active_hosted_selections']:print('V1_INDEPENDENT_RENEWAL_REQUIRED=YES',flush=True)
    print('V1_RELEASE_PLAN=PASS STAGING_ONLY=YES ACTIVATION_AUTHORIZED=NO',flush=True)


def selftest():
    import copy
    # Every possible suffix of this exact tail is supported. Do not depend on
    # production having applied a particular number of migrations already.
    old={'20261213130000_fixture':'0'*64};new=dict(old,**PINS);names=sorted(PINS)
    for i in range(len(names)):
        baseline=dict(old,**{n:PINS[n] for n in names[:i]});plan=plan_for(baseline,new,'a'*40,'b'*40)
        assert [x['name'] for x in plan['pending']]==names[i:]
        assert plan['defaulted_boolean_columns']==({'BuildProject':{'redirectCustomDomains':True}} if '20261215150000_zoebuild_custom_domain_pairs' in names[i:] else {})
        assert ('BuildCustomDomain' in plan['created_tables'])==('20261215010000_zoebuild_custom_domain_lifecycle' in names[i:])
        assert ('BuildCustomDomain' in plan['altered_tables'])==('20261215150000_zoebuild_custom_domain_pairs' in names[i:] and 'BuildCustomDomain' not in plan['created_tables'])
        receipt='BuildProductionRecordInsertReceipt'
        assert (receipt in plan['created_tables'])==('20261216134500_zoebuild_production_record_insert_receipt' in names[i:])
        assert (receipt in plan['altered_tables'])==(receipt not in plan['created_tables'] and any(n[:14] in ('20261216141000','20261216142500') for n in names[i:]))
        assert plan['added_columns'].get(receipt)==(['recoveryBinding','transactionProof'] if receipt not in plan['created_tables'] and '20261216142500_zoebuild_production_record_transaction_proof' in names[i:] else None)
        assert ('seoSettings' in plan['added_columns'].get('BuildProject',[]))==('20261216150000_zoebuild_native_seo_settings' in names[i:])
        if receipt in plan['created_tables']:assert 'BuildProject' in plan['reference_tables']
        assert not set(plan['created_tables'])&set(plan['added_columns'])
    assert plan_for(new,new,'a'*40,'b'*40) is None
    def reject(fn):
        try:fn()
        except RuntimeError:return
        raise AssertionError('V1_PLAN_EXPECTED_REJECTION')
    reject(lambda:plan_for(old,dict(new,**{names[-1]:'f'*64}),'a'*40,'b'*40))
    reject(lambda:plan_for(old,dict(new,**{'20261216000000_unknown':'e'*64}),'a'*40,'b'*40))
    reject(lambda:plan_for(dict(old,**{names[1]:PINS[names[1]]}),new,'a'*40,'b'*40))
    plan=plan_for(old,new,'a'*40,'b'*40);assert len(plan['created_triggers'])==19 and len(plan['policy_transitions'])==3
    pairs=rehearsal.routine_preservation_sql(plan)
    assert any('public."BuildProject"' in x and "'redirectCustomDomains'" in y for x,y in pairs)
    # Preserve the existing typed-default test on the original custom-domain tail.
    pair='20261215150000_zoebuild_custom_domain_pairs'; prior_tail={n:PINS[n] for n in names if n<=pair}
    last=plan_for(dict(old,**{n:PINS[n] for n in names if n<pair}),dict(old,**prior_tail),'a'*40,'b'*40)
    def query(sql):
        if 'pg_get_expr' in sql:return '1'
        if 'json_agg(attname' in sql:return '["primaryCustomHostname"]'
        return '0'
    rehearsal.routine_postconditions(query,last,True)
    reject(lambda:rehearsal.routine_postconditions(lambda s:'0' if 'pg_get_expr' in s else query(s),last,True))
    reject(lambda:rehearsal.routine_postconditions(lambda s:'1' if 'IS DISTINCT FROM' in s else query(s),last,True))
    bad=copy.deepcopy(last);bad['defaulted_boolean_columns']['BuildProject']['redirectCustomDomains']='true';reject(lambda:app.migration_plan(bad,bad['release']))
    bad=copy.deepcopy(last);bad['added_columns']['BuildProject'].append('redirectCustomDomains');reject(lambda:app.migration_plan(bad,bad['release']))
    sql=__import__('migration_authority').routine_sql(last,['app_role']);assert 'redirectCustomDomains' in sql and 'BuildCustomDomain' in sql and 'relowner' in sql
    # Real byte pins and rehearsal metadata for the four newly reviewed migrations.
    receipt='BuildProductionRecordInsertReceipt';new_tail=[n for n in names if n.startswith('20261216')]
    from hashlib import sha256
    migration_root=HERE.parents[4]/'packages/db/prisma/migrations'
    assert len(new_tail)==4
    for n in new_tail:assert sha256((migration_root/n/'migration.sql').read_bytes()).hexdigest()==PINS[n]
    before_tail=dict(old,**{n:PINS[n] for n in names if n<new_tail[0]})
    new16={n:h for n,h in new.items() if n<=new_tail[-1]}
    full=plan_for(before_tail,new16,'a'*40,'b'*40)
    assert full['created_tables']==[receipt] and full['reference_tables']==['BuildProject'] and full['added_columns']=={'BuildProject':['seoSettings']} and not full['altered_tables']
    later=plan_for(dict(before_tail,**{new_tail[0]:PINS[new_tail[0]]}),new16,'a'*40,'b'*40)
    assert later['altered_tables']==[receipt] and later['added_columns']=={'BuildProject':['seoSettings'],receipt:['recoveryBinding','transactionProof']}
    assert any('public."'+receipt+'"' in x and "'transactionProof'" in y for x,y in rehearsal.routine_preservation_sql(later))
    def query_tail(s):
        if 'json_agg(attname' in s:return '["seoSettings"]' if 'BuildProject' in s else '["recoveryBinding","transactionProof"]'
        if 'FROM pg_class' in s:return '1'
        return '0'
    rehearsal.routine_postconditions(query_tail,full,True);rehearsal.routine_postconditions(query_tail,later,True)
    reject(lambda:rehearsal.routine_postconditions(lambda s:'1' if 'IS NOT NULL' in s else query_tail(s),later,True))
    assert receipt in __import__('migration_authority').routine_sql(later,['app_role'])
    billing_names=[n for n in names if n.startswith('20261218')]
    assert len(billing_names)==2
    for n in billing_names:assert sha256((migration_root/n/'migration.sql').read_bytes()).hexdigest()==PINS[n]
    billing_new={n:h for n,h in new.items() if n<=billing_names[-1]}
    billing=plan_for(new16,billing_new,'a'*40,'b'*40)
    assert billing['created_tables']==['PlatformBillingIdentity','PlatformProductCheckoutReservation','PlatformSubscriptionHistoryReview']
    assert billing['reference_tables']==['Subscription','User']
    assert 'AiCreditLedgerEntry' in billing['preserve_tables']
    identity_only=plan_for(dict(new16,**{billing_names[0]:PINS[billing_names[0]]}),billing_new,'a'*40,'b'*40)
    assert identity_only['created_tables']==['PlatformBillingIdentity','PlatformProductCheckoutReservation']
    assert identity_only['reference_tables']==['User']
    redirect='20261220130000_zoebuild_domain_redirects'
    assert sha256((migration_root/redirect/'migration.sql').read_bytes()).hexdigest()==PINS[redirect]
    assert plan_for(billing_new,new,'a'*40,'b'*40)['added_columns']=={'BuildProject':['domainRedirects']}
    # Execute the remote source locally using an isolated mocked Docker/SQL
    # interface; verify that returned evidence excludes the raw ledger rows.
    source=REMOTE+'\n'+inspect.getsource(a.ledger_compare);g={};exec(compile(source,'v1-read-only-remote','exec'),g)
    from unittest.mock import Mock,patch
    import contextlib,io
    counts={k:0 for k in act.COUNTS};identity={'db':'zoeskoul','major':17,'system_id':'123','primary':True};rows=[{'name':n,'sha':h,'state':'applied'} for n,h in old.items()]
    g['snapshots']=Mock(return_value={'fixture':['id','image','started',0]});g['read']=Mock(return_value='\n'.join((json.dumps(identity),'on',json.dumps(rows),json.dumps(counts))))
    args=('fixture','123','a'*40,'[]',json.dumps(new),json.dumps(names),'SELECT FIXTURE')
    with patch('os.geteuid',return_value=0),patch('socket.gethostname',return_value='fixture'),contextlib.redirect_stdout(io.StringIO()) as output:
        g['main'](*args)
        assert 'V1_RELEASE_LIVE_READ_ONLY=PASS' in output.getvalue() and '"state":"applied"' not in output.getvalue()
        g['read'].return_value='\n'.join((json.dumps(identity),'off',json.dumps(rows),json.dumps(counts)));reject(lambda:g['main'](*args))
        g['read'].return_value='\n'.join((json.dumps(identity),'on',json.dumps(rows+[{ 'name':names[0],'sha':PINS[names[0]],'state':'applied'}]),json.dumps(counts)));reject(lambda:g['main'](*args))
    # A dirty checkout is usable only for committed-source status. It must
    # never produce a migration plan or be represented as release acceptance.
    from types import SimpleNamespace
    engine=SimpleNamespace(manifest=Mock(return_value={}))
    cli=['fixture.json','--baseline-revision','a'*40,'--release-sha','b'*40]
    def git_output(args,**kwargs):
        return 'b'*40 if args[1]=='rev-parse' else b' M fixture\n'
    with patch('subprocess.check_output',side_effect=git_output),patch('subprocess.run'),patch.object(app,'git_migration_inventory',side_effect=lambda root,rev:old if rev=='a'*40 else new),patch(__name__+'.live_review',return_value={'workloads':counts}) as review,contextlib.redirect_stdout(io.StringIO()) as output:
        main(engine,cli+['--status-only'])
        assert review.call_count==1 and 'WORKING_TREE_ACCEPTED=NO' in output.getvalue()
        reject(lambda:main(engine,cli+['--output','never-created.json']))
        reject(lambda:main(engine,cli+['--status-only','--output','never-created.json']))
        reject(lambda:main(engine,cli))
        assert review.call_count==1
    print(f'V1_RELEASE_PLAN_SELF_TEST=PASS ({len(PINS)} migration suffixes, no-change, typed defaults, exact pins, status-only scope and mocked live ledger; no host access)',flush=True)
