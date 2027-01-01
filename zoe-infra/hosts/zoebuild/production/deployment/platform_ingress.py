"""Combined release public ingress fence; internal transaction phase only.

An enclosing controller supplies two reviewed, protected Caddyfiles and an
approved plan, holds deployment.lock, journals mutations and handles private
Build/Runner admission separately. No standalone production mutation CLI.
"""
import copy
import fnmatch
import json
from pathlib import Path

import checks
import coordinated_database as database
import coordinated_fence as fence
import coordinated_host_review as review
import coordinated_services as services
import mail_release as mail
from coordinated_journal import digest, private
from deploy import require as need, sha

REQUIRED = frozenset(fence.HOSTS | {mail.MAIL})
OPTIONAL = frozenset({'www.zoeskoul.com'})


def scope(manifest):
    mail.validate(manifest,allow_workspace=True)
    need(manifest['cluster'] == database.SYSTEM, 'PLATFORM_INGRESS_MAIL_CLUSTER')
    # A customer site is not a platform vhost. Its form path needs its own
    # scoped fence; never replace the entire customer site with maintenance.
    need(not any(t['sites'] for t in manifest['tenants']),
         'PLATFORM_INGRESS_CUSTOM_FORM_FENCE_REQUIRED')
    return REQUIRED | OPTIONAL


def response_only(handlers):
    """Accept only an unconditional 503, possibly inside Caddy's subroute."""
    if not isinstance(handlers, list) or len(handlers) != 1:
        return False
    h = handlers[0]
    if not isinstance(h, dict): return False
    if h.get('handler') == 'static_response':
        return (set(h) <= {'handler','status_code','body','headers'} and
                str(h.get('status_code')) == '503' and
                isinstance(h.get('body',''),str) and
                '{' not in h.get('body','') and
                h.get('headers',{}) in ({}, {'Retry-After':['60']}))
    if h.get('handler') != 'subroute' or set(h) != {'handler','routes'}:
        return False
    routes = h['routes']
    return (isinstance(routes,list) and len(routes)==1 and
            isinstance(routes[0],dict) and set(routes[0]) <= {'handle','terminal'} and
            response_only(routes[0].get('handle')))


def verify_pair(original, closed, manifest):
    """Compare complete adapted configurations; retain route order and TLS.

    All targeted routes must be exact-host matches, with no path/header
    exceptions. No changes to server settings, other apps or other routes.
    """
    allowed = scope(manifest)
    projected = copy.deepcopy(closed)
    before = original['apps']['http']['servers']
    after = projected['apps']['http']['servers']
    need(set(before)==set(after),'PLATFORM_INGRESS_SERVER_DRIFT')
    seen=set()
    for name,server in before.items():
        old_routes=server.get('routes',[])
        new_routes=after[name].get('routes',[])
        need(len(old_routes)==len(new_routes),'PLATFORM_INGRESS_ROUTE_COUNT')
        # A preceding wildcard or hostless route could intercept a request
        # before its exact-host fence, including only on selected paths.
        # Reject that ambiguity instead of relying on a finite HTTP probe.
        pending={h for route in old_routes for m in route.get('match',[])
                 for h in m.get('host',[]) if h in allowed}
        for index,(old,new) in enumerate(zip(old_routes,new_routes)):
            match=old.get('match',[])
            hosts={h for m in match for h in m.get('host',[])}
            if not hosts & allowed:
                if pending:
                    need(bool(match) and all(m.get('host') and not any(
                        fnmatch.fnmatchcase(h,pattern.lower())
                        for h in pending for pattern in m['host']) for m in match),
                        'PLATFORM_INGRESS_PRECEDING_ROUTE')
                continue
            need(bool(match) and all(set(m)=={'host'} and m['host'] and
                 set(m['host']) <= allowed for m in match), 'PLATFORM_INGRESS_MIXED_ROUTE')
            need(old.get('terminal') is True,'PLATFORM_INGRESS_NONTERMINAL_ROUTE')
            need(response_only(new.get('handle')),'PLATFORM_INGRESS_NOT_CLOSED')
            need('handle' in old and not response_only(old['handle']), 'PLATFORM_INGRESS_BASELINE_CLOSED')
            new_routes[index]['handle']=copy.deepcopy(old['handle'])
            seen.update(hosts)
            pending.difference_update(hosts)
    need(REQUIRED<=seen,'PLATFORM_INGRESS_MISSING_HOST')
    need(projected==original,'PLATFORM_INGRESS_UNRELATED_DRIFT')
    return sorted(seen)


class Edge(fence.Edge):
    """Reuse the canonical inode-preserving reload and loaded-config check."""
    def __init__(self, original: Path, closed: Path, manifest, plan=None):
        self.args=checks.D+['exec','-i',services.EDGE]
        self.raw={}; self.pins={}; docs={}
        for name,path in [('original',original),('fenced',closed)]:
            private(path)
            self.raw[name]=path.read_bytes()
            need(0<len(self.raw[name])<=4*1024*1024,'PLATFORM_INGRESS_FILE_SIZE')
            docs[name]=json.loads(database.command(self.args+['caddy','adapt','--validate',
                '--adapter','caddyfile','--config','-'],self.raw[name]))
            self.pins[name]=digest(docs[name])
        self.hosts=verify_pair(docs['original'],docs['fenced'],manifest)
        need(self.pins['original']!=self.pins['fenced'],'PLATFORM_INGRESS_IDENTICAL')
        row=services.rows()[services.EDGE]
        need(services.healthy(row),'PLATFORM_INGRESS_EDGE_NOT_RUNNING')
        info=review.edge_file([row])
        need(info['path']==str(fence.EDGE_PATH),'PLATFORM_INGRESS_EDGE_MOUNT')
        self.plan=dict(edge_id=row['Id'],edge_image=row['Image'],mail=digest(manifest),
                       hosts=self.hosts,raw={n:sha(v) for n,v in self.raw.items()},
                       adapted=self.pins.copy())
        if plan is None:
            need(self.state()==('original','original'),'PLATFORM_INGRESS_ORIGINAL_NOT_LOADED')
        else:
            need(plan==self.plan,'PLATFORM_INGRESS_PLAN_DRIFT')

    def verify_identity(self):
        row=services.rows()[services.EDGE]
        need(services.healthy(row) and row['Id']==self.plan['edge_id'] and
             row['Image']==self.plan['edge_image'],'PLATFORM_INGRESS_EDGE_IDENTITY')
        info=review.edge_file([row])
        need(info['path']==str(fence.EDGE_PATH),'PLATFORM_INGRESS_EDGE_MOUNT')

    def probe_closed(self):
        self.verify_identity()
        need(self.state()==('fenced','fenced'),'PLATFORM_INGRESS_NOT_LOADED')
        probes=[(host,'/','GET') for host in self.hosts]
        probes += [(host,path,'POST') for host,path in (
            ('zoeskoul.com','/api/stripe/webhook'),
            ('origin-web.zoeskoul.com','/api/stripe/webhook'),
            ('payments.zoeskoul.com','/webhooks/platform/stripe'),
            (mail.MAIL,'/api/application'))]
        for host,path,method in probes:
            result=database.command(['curl','-sS','--noproxy','*','--max-time','10',
                '--resolve',host+':443:127.0.0.1','-o','/dev/null','-w','%{http_code}',
                '-X',method,'https://'+host+path])
            need(result==b'503','PLATFORM_INGRESS_PROBE:'+host)
        self.verify_identity()
        need(self.state()==('fenced','fenced'),'PLATFORM_INGRESS_LOST')

    def transition(self,target,*,approval,assert_guard,record,events):
        """Journal before the actual reload; observe lost acknowledgments.

        Reopen only when the enclosing transaction supplies its actual
        candidate/authority readiness guard. No fallback or auto-reopen.
        """
        need(approval==digest(self.plan) and target in self.raw,'PLATFORM_INGRESS_APPROVAL')
        source='original' if target=='fenced' else 'fenced'
        intent='platform-ingress-'+target+'-intent'
        done='platform-ingress-'+target+'-loaded'
        if target=='original':
            need('platform-ingress-fenced-loaded' in events,'PLATFORM_INGRESS_NOT_PREVIOUSLY_CLOSED')
        assert_guard();self.verify_identity()
        state=self.state()
        if done in events:
            need(intent in events and state==(target,target),'PLATFORM_INGRESS_COMPLETION_DRIFT')
        else:
            if intent not in events:
                need(state==(source,source),'PLATFORM_INGRESS_UNJOURNALED_CHANGE')
                record(intent,{'plan':approval})
                need(intent in events,'PLATFORM_INGRESS_JOURNAL_NOT_UPDATED')
            assert_guard();self.verify_identity()
            state=self.state()
            if state in ((source,source),(target,source)):
                self.change(source,target)
            else:
                need(state==(target,target),'PLATFORM_INGRESS_UNCERTAIN')
            self.verify_identity()
            need(self.state()==(target,target),'PLATFORM_INGRESS_RELOAD_FAILED')
        if target=='fenced': self.probe_closed()
        assert_guard();self.verify_identity()
        need(self.state()==(target,target),'PLATFORM_INGRESS_COMPLETION_DRIFT')
        if done not in events:
            record(done,{'plan':approval,'loaded':self.pins[target]})
            need(done in events,'PLATFORM_INGRESS_JOURNAL_NOT_UPDATED')
