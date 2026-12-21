"""Version two plan review tests, without accepting a DB activation request."""
import copy
import json
import unittest
import hosting_upgrade as h
import release_stage_hosted_test as f

class DatabaseStageReview(unittest.TestCase):
    def setUp(self):
        self.plan=copy.deepcopy(f.PLAN)
        self.plan['version']=2
        for config in ('oldConfig','newConfig'):
            self.plan[config]['projects'][f.PROJECT]['databaseRequired']=True
        self.plan['databaseCoverage']={'projects':[f.PROJECT],'sha256':'e'*64}
        def release(digest,active,app,relay):
            old={**f.OLD_RECEIPT,'databaseRuntime':{'relay':'relay-'+digest}}
            new={**old,'image':f.HOST,'revision':f.REV,'imageId':f.NEW_ID}
            return {'digest':digest,'active':active,'oldReceipt':json.dumps(old),'newReceipt':json.dumps(new),
                    'lifecycle':{'state':'running'},'databasePair':{'targetSha256':'f'*64,'appId':app,'relayId':relay,
                        'appRunning':active,'relayRunning':active}}
        self.plan['projects'][0]['releases']=[release('a'*64,True,'1'*64,'2'*64),release('b'*64,False,'3'*64,'4'*64)]
    def test_active_and_retained_pairs(self):
        review=h.static_stage_plan_summary(self.plan)
        self.assertEqual(review['blockers'],['DATABASE_LEASE_MAINTENANCE_REQUIRED'])
        self.assertTrue(all(x['containerPresent'] and x['database'] for x in review['projects'][0]['retainedReleases']))
        self.assertEqual(h.database_plan_container_scope(self.plan),({'1'*64:True,'2'*64:True,'3'*64:False,'4'*64:False},0))
    def test_mutated_plan_scope_denied(self):
        for change in ('coverage','duplicate','missing','active_stopped','receipt'):
            plan=copy.deepcopy(self.plan);releases=plan['projects'][0]['releases']
            if change=='coverage':plan['databaseCoverage']['projects']=[]
            if change=='duplicate':releases[1]['databasePair']['appId']='1'*64
            if change=='missing':releases[0].pop('databasePair')
            if change=='active_stopped':releases[0]['databasePair']['relayRunning']=False
            if change=='receipt':
                receipt=json.loads(releases[0]['newReceipt']);receipt['databaseRuntime']['relay']='other'
                releases[0]['newReceipt']=json.dumps(receipt)
            with self.subTest(change=change),self.assertRaises(RuntimeError):h.static_stage_plan_summary(plan)
    def test_mixed_and_multiple_database_projects(self):
        plan=copy.deepcopy(self.plan)
        static=copy.deepcopy(f.PLAN['projects'][0]);static['project']='static-fixture'
        second=copy.deepcopy(plan['projects'][0]);second['project']='second-db'
        for i,row in enumerate(second['releases']):
            row['digest']=str(i+5)*64;row['databasePair'].update(appId=str(i+5)*64,relayId=str(i+7)*64)
        for cfg in ('oldConfig','newConfig'):
            plan[cfg]['projects'].update({'static-fixture':{'databaseRequired':False},'second-db':{'databaseRequired':True}})
        plan['projects'].extend([static,second]);plan['databaseCoverage']['projects'].append('second-db')
        pairs,count=h.database_plan_container_scope(plan)
        self.assertEqual(len(pairs),8);self.assertEqual(count,1)
        self.assertEqual(len(h.static_stage_plan_summary(plan)['projects']),3)
    def test_selected_snapshot_counts_all_database_containers(self):
        def container(image,running):
            return [image,'fixture-start',running,0,{'Name':'unless-stopped'}]
        fields={'active':{f.PROJECT:{}},'controller':'/fixture','controllerPins':{},
                'configSha256':{str(h.POLICY):'a'*64},'gatewayProcessSha256':'b'*64}
        expected={**fields,'projectsSha256':h.static_stage_projects_sha256(self.plan),
                  'containers':{cid:container(f.OLD_ID,running) for cid,running in h.database_plan_container_scope(self.plan)[0].items()}}
        policy={k:v for k,v in self.plan['newConfig'].items() if k!='projects'}
        policy_pin=h.sha((json.dumps(policy,sort_keys=True,indent=2)+'\n').encode())
        observed={**fields,'projectsSha256':h.static_stage_projects_sha256(self.plan,candidate=True),
                  'configSha256':{str(h.POLICY):policy_pin},'gatewayProcessSha256':'c'*64,
                  'containers':{str(i+5)*64:container(f.NEW_ID,i<2) for i in range(4)}}
        self.assertEqual(h.validate_static_selected_snapshot(self.plan,expected,observed,policy_sha256=policy_pin),observed)
        for mutation in ('missing-relay','retained-started','old-relay-id'):
            before=copy.deepcopy(expected);after=copy.deepcopy(observed)
            if mutation=='missing-relay':after['containers'].pop('5'*64)
            if mutation=='retained-started':after['containers']['7'*64][2]=True
            if mutation=='old-relay-id':before['containers']['e'*64]=before['containers'].pop('2'*64)
            with self.subTest(mutation=mutation),self.assertRaises(RuntimeError):
                h.validate_static_selected_snapshot(self.plan,before,after,policy_sha256=policy_pin)

    def test_stage_validator_still_denies_unbound_database_rollout(self):
        request={'image':f.HOST,'review':h.static_stage_plan_summary(self.plan),'prepared':f.PINS,
                 'preparation_sha256':'a'*64,'build_receipt_sha256':'b'*64}
        with self.assertRaisesRegex(RuntimeError,'REVIEW_SCOPE'):
            h.validate_static_stage_request(f.CFG,request)

if __name__=='__main__':unittest.main()
