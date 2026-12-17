"""Committed production HTTP authority; no pending or hostname-only grants."""
import time
import datetime
import re
import publication_state as state_io
import production_runtime_grants as grants
from fenced_state import require, matches, ID, HEX, TOKEN

FIELDS={'projectId','ownerId','hostname','operationId','deploymentId','fence','sourceVersion','artifactHash','objectSha256','snapshotSha256','activatedAt','databaseRequired','customHostnames','issuedAtMs','expiresAtMs'}
CUSTOM_HOST=re.compile(r'[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+\Z')

def public_social_image_path(value):
    return isinstance(value,str) and len(value)<=512 and '..' not in value and re.fullmatch(r'/(?:[A-Za-z0-9_-][A-Za-z0-9._-]*/)*[A-Za-z0-9_-][A-Za-z0-9._-]*\.(?:png|jpe?g|webp|gif)',value,re.I|re.ASCII) is not None

def validate(g,entry,state,now=None):
    now=time.time_ns()//1000000 if now is None else now
    require(isinstance(g,dict) and FIELDS<=set(g)<=FIELDS|{'redirectCustomHostname','showZoeBuildBranding','socialImagePath'},'HOSTING_ROUTE_GRANT_SHAPE')
    require(type(g['issuedAtMs']) is int and type(g['expiresAtMs']) is int and g['expiresAtMs']-g['issuedAtMs']==grants.TTL_MS and 0<g['issuedAtMs']<=now+grants.SKEW_MS and now<g['expiresAtMs'],'HOSTING_ROUTE_GRANT_EXPIRED')
    op=entry['operation'];target=op['target']
    require(matches(ID,g['ownerId']) and matches(TOKEN,g['activatedAt']) and g['fence']==state['fence'] and state['intent']==op and state_io.match_runtime(g,state),'HOSTING_ROUTE_FENCE')
    datetime.datetime.fromisoformat(g['activatedAt'])
    require(g['projectId']==op['projectId'] and g['operationId']==op['operationId'] and g['hostname']==entry['host'] and type(g['databaseRequired']) is bool and g['databaseRequired']==entry['databaseRequired'] and matches(HEX,g['snapshotSha256']) and g['snapshotSha256']==entry['snapshotSha256'] and type(g['sourceVersion']) is int and all(g[k]==target[k] for k in ('deploymentId','sourceVersion','artifactHash','objectSha256')),'HOSTING_ROUTE_IDENTITY')
    custom=g['customHostnames'];require(isinstance(custom,list) and len(custom)<=2 and len(set(h for h in custom if isinstance(h,str)))==len(custom) and all(isinstance(h,str) and len(h)<=253 and not any(label.startswith('xn--') for label in h.split('.')) and CUSTOM_HOST.fullmatch(h) and not any(h==suffix or h.endswith('.'+suffix) for suffix in ('zoebuild.site','zoeskoul.com','sites.zoebuild.test')) for h in custom),'HOSTING_ROUTE_CUSTOM_HOST')
    if len(custom)==2:
        a,b=custom
        require((a=='www.'+b and not b.startswith('www.')) or (b=='www.'+a and not a.startswith('www.')),'HOSTING_ROUTE_CUSTOM_PAIR')
    if 'showZoeBuildBranding' in g:require(type(g['showZoeBuildBranding']) is bool,'HOSTING_ROUTE_BRANDING_POLICY')
    if 'socialImagePath' in g:require(public_social_image_path(g['socialImagePath']),'HOSTING_ROUTE_SOCIAL_IMAGE_PATH')
    if 'redirectCustomHostname' in g:
        require(len(custom)==2 and isinstance(g['redirectCustomHostname'],str) and g['redirectCustomHostname'] in custom,'HOSTING_ROUTE_CUSTOM_REDIRECT')
    return g

def read(root,entry):
    # Serving never creates a missing grant directory or state.
    return validate(state_io.read_private(grants.directory(root,False)/'route.json'),entry,state_io.read_runtime(root,entry['operation']['projectId']))

def install(root,entry,g):
    # Custom hostnames are renewable authorization, not release identity. A
    # newer validated grant must be able to add or revoke one without changing
    # the committed fence. The gateway includes the list in its in-flight guard.
    return grants.install_record(root,entry,g,'route',validate,FIELDS-{'issuedAtMs','expiresAtMs','customHostnames'})
