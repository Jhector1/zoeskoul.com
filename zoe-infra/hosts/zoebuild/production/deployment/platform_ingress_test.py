import copy
from unittest import TestCase
from unittest.mock import Mock, patch

import platform_ingress as p
from storage_release_test import fixture


def documents():
    hosts=sorted(p.REQUIRED|p.OPTIONAL)
    original={'apps':{'http':{'servers':{'public':{'routes':[
        {'match':[{'host':[host]}],'terminal':True,'handle':[{'handler':'reverse_proxy','upstreams':[{'dial':'backend:3000'}]}]}
        for host in hosts]+[{'match':[{'host':['customer.example']}],'terminal':True,'handle':[{'handler':'reverse_proxy'}]}],
        'logs':{'logger_names':{'customer.example':'log0'}}}}},'tls':{'certificates':{'load_files':[]}}}}
    closed=copy.deepcopy(original)
    for route in closed['apps']['http']['servers']['public']['routes'][:-1]:
        route['handle']=[{'handler':'subroute','routes':[{'handle':[{'handler':'static_response','status_code':503,'body':'Maintenance'}]}]}]
    return original,closed


class IngressTests(TestCase):
    def setUp(self):
        self.mail=fixture()['mail'];self.mail['cluster']=p.database.SYSTEM
        for t in self.mail['tenants']:t['sites']={}
        self.old,self.new=documents()
    def routes(self,doc):return doc['apps']['http']['servers']['public']['routes']
    def verify(self):return p.verify_pair(self.old,self.new,self.mail)
    def test_scoped_pair(self):self.assertEqual(self.verify(),sorted(p.REQUIRED|p.OPTIONAL))
    def test_missing_host(self):
        self.routes(self.old).pop(0);self.routes(self.new).pop(0)
        with self.assertRaisesRegex(RuntimeError,'MISSING_HOST'):self.verify()
    def test_unrelated_route_and_tls(self):
        self.routes(self.new)[-1]['handle']=[]
        with self.assertRaisesRegex(RuntimeError,'UNRELATED_DRIFT'):self.verify()
        self.old,self.new=documents();self.new['apps']['tls']={}
        with self.assertRaisesRegex(RuntimeError,'UNRELATED_DRIFT'):self.verify()
    def test_mixed_and_path_scope(self):
        for match in ([{'host':['zoeskoul.com','customer.example']}],[{'host':['zoeskoul.com'],'path':['/api/*']}],[{'host':['zoeskoul.com']},{'path':['/*']}]):
            self.old,self.new=documents();self.routes(self.old)[0]['match']=match
            with self.assertRaisesRegex(RuntimeError,'MIXED_ROUTE'):self.verify()
    def test_nonterminal_and_proxy(self):
        self.routes(self.old)[0]['terminal']=False
        with self.assertRaisesRegex(RuntimeError,'NONTERMINAL'):self.verify()
        self.old,self.new=documents();self.routes(self.new)[0]['handle'].append({'handler':'reverse_proxy'})
        with self.assertRaisesRegex(RuntimeError,'NOT_CLOSED'):self.verify()
    def test_conditional_or_redirect_denied(self):
        self.routes(self.new)[0]['handle'][0]['routes'][0]['match']=[{'path':['/']}]
        with self.assertRaisesRegex(RuntimeError,'NOT_CLOSED'):self.verify()
        self.old,self.new=documents();self.routes(self.new)[0]['handle']=[{'handler':'static_response','status_code':302}]
        with self.assertRaisesRegex(RuntimeError,'NOT_CLOSED'):self.verify()
    def test_custom_form_requires_own_fence(self):
        t=self.mail['tenants'][0];t['features']=list(set(t['features'])|{'forms','mailbox'});t['sites']={'customer.example':t['projects'][0]}
        with self.assertRaisesRegex(RuntimeError,'CUSTOM_FORM'):self.verify()
    def test_preceding_wildcard_and_hostless_route(self):
        for match in ([{'host':['*.zoeskoul.com']}],[{'path':['/api/*']}],[]):
            self.old,self.new=documents()
            route={'match':match,'handle':[{'handler':'reverse_proxy'}]}
            self.routes(self.old).insert(0,route);self.routes(self.new).insert(0,copy.deepcopy(route))
            with self.assertRaisesRegex(RuntimeError,'PRECEDING_ROUTE'):self.verify()
    def test_changed_order_denied(self):
        self.routes(self.new).reverse()
        with self.assertRaises(RuntimeError):self.verify()
    def edge(self):
        e=p.Edge.__new__(p.Edge);e.plan={'fixture':1};e.raw={'original':b'a','fenced':b'b'};e.pins={'original':'a','fenced':'b'}
        e.hosts=sorted(p.REQUIRED);e.verify_identity=Mock();e.probe_closed=Mock()
        self.state=('original','original');e.state=lambda:self.state
        def change(source,target):self.state=(target,target)
        e.change=Mock(side_effect=change);return e
    def run_transition(self,e,target='fenced',events=None,guard=None,approval=None):
        if events is None:events=[]
        e.transition(target,approval=approval or p.digest(e.plan),assert_guard=guard or Mock(),
                     record=lambda name,detail:events.append(name),events=events)
        return events
    def test_close_and_reopen(self):
        e=self.edge();events=self.run_transition(e)
        self.assertEqual(events,['platform-ingress-fenced-intent','platform-ingress-fenced-loaded']);e.probe_closed.assert_called_once()
        self.run_transition(e,'original',events);self.assertEqual(self.state,('original','original'))
        self.assertEqual(e.change.call_count,2)
    def test_lost_ack_and_staged_resume(self):
        for state,calls in [(('fenced','fenced'),0),(('fenced','original'),1)]:
            e=self.edge();self.state=state;events=['platform-ingress-fenced-intent'];self.run_transition(e,events=events)
            self.assertEqual(e.change.call_count,calls)
    def test_unjournaled_change_and_bad_approval(self):
        e=self.edge();self.state=('fenced','fenced')
        with self.assertRaisesRegex(RuntimeError,'UNJOURNALED'):self.run_transition(e)
        with self.assertRaisesRegex(RuntimeError,'APPROVAL'):self.run_transition(e,approval='bad')
        e.change.assert_not_called()
    def test_no_open_without_guard_and_prior_close(self):
        e=self.edge();self.state=('fenced','fenced')
        with self.assertRaisesRegex(RuntimeError,'PREVIOUSLY_CLOSED'):self.run_transition(e,'original')
        with self.assertRaisesRegex(RuntimeError,'not ready'):self.run_transition(e,'original',events=['platform-ingress-fenced-loaded'],guard=Mock(side_effect=RuntimeError('not ready')))
        e.change.assert_not_called()
    def test_actual_probe_codes(self):
        e=self.edge();self.state=('fenced','fenced');del e.probe_closed
        with patch.object(p.database,'command',return_value=b'503') as run:
            e.probe_closed();self.assertEqual(run.call_count,len(p.REQUIRED)+4)
        with patch.object(p.database,'command',return_value=b'200'):
            with self.assertRaisesRegex(RuntimeError,'PROBE'):e.probe_closed()
