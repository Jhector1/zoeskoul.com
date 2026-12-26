"""Committed production HTTP authority; no pending or hostname-only grants."""
import time
import datetime
import re
import publication_state as state_io
import production_runtime_grants as grants
from fenced_state import require, matches, ID, HEX, TOKEN

FIELDS={'projectId','ownerId','hostname','operationId','deploymentId','fence','sourceVersion','artifactHash','objectSha256','snapshotSha256','activatedAt','databaseRequired','customHostnames','issuedAtMs','expiresAtMs'}
CUSTOM_HOST=re.compile(r'[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+\Z')

# Generated from hostedCustomDomainPair.ts by policy:sync.
MAX_CUSTOM_HOSTS=10
MAX_DOMAIN_REDIRECTS=MAX_CUSTOM_HOSTS+1

def validate_domain_redirects(rows,canonical,custom,domain='zoebuild.site'):
    """Same fixed tuple protocol as hostedDomainRedirectPolicy.ts.
    This is defense in depth at the committed grant boundary."""
    names={canonical,*custom}
    def external(host):
        return isinstance(host,str) and len(host)<=253 and CUSTOM_HOST.fullmatch(host) and not any(x.startswith('xn--') for x in host.split('.')) and re.fullmatch(r'[a-z][a-z0-9-]*',host.split('.')[-1]) and host.split('.')[-1] not in ('example','invalid','localhost','local','internal','test') and not any(host==s or host.endswith('.'+s) for s in ('zoebuild.site','zoeskoul.com','sites.zoebuild.test',domain))
    require(isinstance(rows,list) and len(rows)<=MAX_DOMAIN_REDIRECTS and all(isinstance(r,list) and len(r)==3 and all(isinstance(v,str) for v in r) for r in rows),'HOSTING_ROUTE_REDIRECT_SHAPE')
    sources=[r[0] for r in rows]
    require(sources==sorted(set(sources)),'HOSTING_ROUTE_REDIRECT_ORDER')
    for source,target,kind in rows:
        require(source in names and target not in sources and (kind=='project' and target in names or kind=='external' and target not in names and external(target)),'HOSTING_ROUTE_REDIRECT_SCOPE')
    return rows

def public_social_image_path(value):
    return isinstance(value,str) and len(value)<=512 and '..' not in value and re.fullmatch(r'/(?:[A-Za-z0-9_-][A-Za-z0-9._-]*/)*[A-Za-z0-9_-][A-Za-z0-9._-]*\.(?:png|jpe?g|webp|gif)',value,re.I|re.ASCII) is not None

def validate(g,entry,state,now=None):
    now=time.time_ns()//1000000 if now is None else now
    require(isinstance(g,dict) and FIELDS<=set(g)<=FIELDS|{'redirectCustomHostname','showZoeBuildBranding','socialImagePath','domainRedirects'},'HOSTING_ROUTE_GRANT_SHAPE')
    require(type(g['issuedAtMs']) is int and type(g['expiresAtMs']) is int and g['expiresAtMs']-g['issuedAtMs']==grants.TTL_MS and 0<g['issuedAtMs']<=now+grants.SKEW_MS and now<g['expiresAtMs'],'HOSTING_ROUTE_GRANT_EXPIRED')
    op=entry['operation'];target=op['target']
    require(matches(ID,g['ownerId']) and matches(TOKEN,g['activatedAt']) and g['fence']==state['fence'] and state['intent']==op and state_io.match_runtime(g,state),'HOSTING_ROUTE_FENCE')
    datetime.datetime.fromisoformat(g['activatedAt'])
    require(g['projectId']==op['projectId'] and g['operationId']==op['operationId'] and g['hostname']==entry['host'] and type(g['databaseRequired']) is bool and g['databaseRequired']==entry['databaseRequired'] and matches(HEX,g['snapshotSha256']) and g['snapshotSha256']==entry['snapshotSha256'] and type(g['sourceVersion']) is int and all(g[k]==target[k] for k in ('deploymentId','sourceVersion','artifactHash','objectSha256')),'HOSTING_ROUTE_IDENTITY')
    custom=g['customHostnames'];require(isinstance(custom,list) and len(custom)<=(MAX_CUSTOM_HOSTS if 'domainRedirects' in g else 2) and len(set(h for h in custom if isinstance(h,str)))==len(custom) and all(isinstance(h,str) and len(h)<=253 and not any(label.startswith('xn--') for label in h.split('.')) and CUSTOM_HOST.fullmatch(h) and not any(h==suffix or h.endswith('.'+suffix) for suffix in ('zoebuild.site','zoeskoul.com','sites.zoebuild.test')) for h in custom),'HOSTING_ROUTE_CUSTOM_HOST')
    if len(custom)==2 and 'domainRedirects' not in g:
        a,b=custom
        require((a=='www.'+b and not b.startswith('www.')) or (b=='www.'+a and not a.startswith('www.')),'HOSTING_ROUTE_CUSTOM_PAIR')
    if 'showZoeBuildBranding' in g:require(type(g['showZoeBuildBranding']) is bool,'HOSTING_ROUTE_BRANDING_POLICY')
    if 'socialImagePath' in g:require(public_social_image_path(g['socialImagePath']),'HOSTING_ROUTE_SOCIAL_IMAGE_PATH')
    if 'redirectCustomHostname' in g:
        require(len(custom)==2 and isinstance(g['redirectCustomHostname'],str) and g['redirectCustomHostname'] in custom,'HOSTING_ROUTE_CUSTOM_REDIRECT')
    if 'domainRedirects' in g:
        require('redirectCustomHostname' not in g,'HOSTING_ROUTE_REDIRECT_AMBIGUOUS')
        validate_domain_redirects(g['domainRedirects'],g['hostname'],custom)
    return g

def read(root,entry):
    # Serving never creates a missing grant directory or state.
    return validate(state_io.read_private(grants.directory(root,False)/'route.json'),entry,state_io.read_runtime(root,entry['operation']['projectId']))

def install(root,entry,g):
    # Custom hostnames are renewable authorization, not release identity. A
    # newer validated grant must be able to add or revoke one without changing
    # the committed fence. The gateway includes the list in its in-flight guard.
    return grants.install_record(root,entry,g,'route',validate,FIELDS-{'issuedAtMs','expiresAtMs','customHostnames'})
