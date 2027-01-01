"""One scoped, detached application update from a verified cutover baseline.
Reuse the verified original coordinator; never run migration or image cleanup.
No automatic retry/rollback after ambiguous service or checkpoint mutations.
"""
import base64,copy,hashlib,io,json,os,pathlib,re,shlex,stat,subprocess,sys,tempfile,time,zipfile
P=pathlib.Path
BASE=P('/var/lib/zoebuild-deploy')
HEX=re.compile('[a-f0-9]{64}')
WEB='zoebuild-web-zoebuild-1';WORKER='zoebuild-web-zoebuild-generation-worker-1';AUTH='zoebuild-web-zoebuild-private-authority-1'
TARGETS=(AUTH,WORKER,WEB)
COUNTS={'queued_runs','running_runs','pending_publications','active_hosted_selections','checkpoints','inflight_media','inflight_deployments','inflight_fly'}
CHECKPOINT_SQL='''SELECT json_build_object('count',count(*),'fingerprint',md5(COALESCE(string_agg(md5(to_jsonb(x)::text),'' ORDER BY "buildProjectId","userId","operationId"),''))) FROM public."ZoeBuildAgentCheckpoint" x'''

def need(ok,msg):
    if not ok:raise RuntimeError(msg)
def sha(b):return hashlib.sha256(b).hexdigest()
def canonical(v):return json.dumps(v,sort_keys=True,separators=(',',':')).encode()
def safe(p,dir=False):
    st=p.lstat();need(st.st_uid==0 and not st.st_mode&0o077 and (stat.S_ISDIR(st.st_mode) if dir else stat.S_ISREG(st.st_mode)),'APP_ACTIVATION_UNSAFE_PATH')
def scope_ok(s):
    need(set(s)=={'schema','run_id','manifest_sha256','web_plan','infra_plan'} and s['schema']==1 and all(isinstance(s[k],str) and HEX.fullmatch(s[k]) for k in ('run_id','manifest_sha256','web_plan','infra_plan')),'APP_ACTIVATION_SCOPE')
def idle(v):
    return set(v)==COUNTS and all(type(x) is int and x>=0 for x in v.values()) and all(v[k]==0 for k in COUNTS-{'checkpoints'})


def fly_adjusted_counts(counts,retained):
    need(isinstance(counts,dict) and set(counts)==COUNTS and all(type(n) is int and n>=0 for n in counts.values())
         and type(retained) is int and 0<=retained<=counts['inflight_fly'],'ROUTINE_FLY_RETENTION_COUNT')
    return dict(counts,inflight_fly=counts['inflight_fly']-retained)

def fly_policy(doc):return 'fly_retained_sample' in doc.get('evidence',{})

def fly_workload_sql(sql):
    from application_update import FLY_RETAINED_COUNT_SQL
    return "SELECT jsonb_build_object('sample',("+sql+"),'fly_retained',("+FLY_RETAINED_COUNT_SQL+"))"

def fly_workload_sample(sample):
    need(isinstance(sample,dict) and set(sample)=={'sample','fly_retained'},'ROUTINE_FLY_SAMPLE_FORMAT')
    return sample['sample'],sample['fly_retained']

def routine_checkpoint(co,doc):
    v=checkpoint(co)
    if fly_policy(doc):
        from application_update import FLY_CHECKPOINT_SQL
        f=json.loads(co.admin(FLY_CHECKPOINT_SQL))
        need(isinstance(f,dict) and set(f)=={'count','fingerprint'} and type(f['count']) is int and f['count']>=0
             and isinstance(f['fingerprint'],str) and HEX.fullmatch(f['fingerprint']),'ROUTINE_FLY_CHECKPOINT_FORMAT')
        v=dict(v,fly=f)
    return v


def pending_aware_idle(counts,reviewed=None):
    if not reviewed:return idle(counts)
    # Only the explicitly reviewed pending intents are subtracted; all other
    # activity counters remain subject to the original strict idle predicate.
    return isinstance(counts,dict) and type(counts.get('pending_publications')) is int and counts['pending_publications']==len(reviewed) and idle(dict(counts,pending_publications=0))


def pending_cte(*,retained_update=False):
    # Exact durable dormant publication intents: a failed command whose database
    # migration succeeded, never activated and never admitted a runtime. updatedAt
    # of the failed command is a probe heartbeat, excluded only from its hash.
    generation='o."expectedGeneration">0' if retained_update else 'o."expectedGeneration"=0'
    metadata_generation='o."expectedGeneration"::text' if retained_update else "'0'"
    # Only the retained-runtime path recognizes a failed update. It must still
    # match the committed selection and exact pre-runtime recovery journal.
    selection='(h."buildProjectId" IS NULL OR (h.generation=0 AND h."deploymentId" IS NULL AND h."activationToken" IS NULL))'
    if retained_update:
        selection="""(h.generation=o."expectedGeneration" AND h."deploymentId" IS NOT NULL AND h."activationToken" IS NOT NULL
 AND EXISTS (SELECT 1 FROM retained s WHERE s.project_id=o."buildProjectId" AND s.identity->>'fence'=o."expectedGeneration"::text)
 AND EXISTS (SELECT 1 FROM public."BuildProject" p JOIN public."CodeProject" cp ON cp.id=p."codeProjectId" WHERE p.id=o."buildProjectId" AND cp."ownerId"=o."requestedByOwnerId")
 AND r.summary='Publication requires reconciliation; no preparation replay'
 AND q.id IS NOT NULL
 AND NOT EXISTS (SELECT 1 FROM public."BuildRun" z WHERE z."buildProjectId"=o."buildProjectId" AND z.id<>r.id AND z.meta->>'operationId'=o.id AND (z.status NOT IN ('succeeded','failed') OR z."completedAt" IS NULL))
 AND NOT EXISTS (SELECT 1 FROM public."BuildResource" z WHERE z."buildProjectId"=o."buildProjectId" AND z.provider='zoebuild-independent-postgres-v1' AND z.type::text='database' AND z.status<>'deleted' AND z.config ? 'publicationOperationId'))"""
    return """SELECT o."buildProjectId" AS project_id,o.id AS operation_id,
 COALESCE(%s AND o.action='publish' AND o."activationToken" IS NULL
 AND o."targetSourceVersion">0 AND o."targetDeploymentId" IS NOT NULL
 AND o."targetArtifactHash" ~ '^[a-f0-9]{64}$' AND o."targetObjectSha256" ~ '^[a-f0-9]{64}$'
 AND r."buildProjectId"=o."buildProjectId" AND r.provider='zoebuild-hosted-publication-command-v1' AND r.operation='deploy'
 AND r.status='failed' AND r."completedAt" IS NOT NULL
 AND r."errorCode" IN ('HOSTED_PUBLICATION_RECONCILIATION_REQUIRED','HOSTED_PUBLICATION_HOSTED_RUNTIME_UNCONFIRMED')
 AND r."sourceVersion"=o."targetSourceVersion" AND r.meta->>'kind'=r.provider
 AND r.meta->>'projectId'=o."buildProjectId" AND r.meta->>'ownerId'=o."requestedByOwnerId"
 AND r.meta->>'operationId'=o.id AND r.meta->>'expectedGeneration'=%s
 AND r.meta->>'sourceVersion'=o."targetSourceVersion"::text AND r.meta->>'snapshotSha256' ~ '^[a-f0-9]{64}$'
 AND b."buildProjectId"=o."buildProjectId" AND b.provider='zoebuild-hosted-production-database-v1' AND b.operation='migrate'
 AND b.status='succeeded' AND b."completedAt" IS NOT NULL AND b."errorCode" IS NULL AND b."sourceVersion"=o."targetSourceVersion"
 AND b.meta->>'kind'=b.provider AND b.meta->>'ownerId'=o."requestedByOwnerId" AND b.meta->>'operationId'=o.id
 AND b.meta->>'deploymentId'=o."targetDeploymentId" AND b.meta->>'snapshotSha256'=r.meta->>'snapshotSha256'
 AND b.meta->>'artifactHash'=o."targetArtifactHash" AND b.meta->>'objectSha256'=o."targetObjectSha256"
 AND b.meta->>'runtime'='not-admitted' AND jsonb_typeof(b.meta->'databaseRequired')='boolean'
 AND %s
 AND NOT EXISTS(SELECT 1 FROM public."BuildRun" q WHERE q.id='hosted-runtime:'||o.id)
 AND (q.id IS NULL OR (q."buildProjectId"=o."buildProjectId" AND q.provider='zoebuild-hosted-publication-resume-v1' AND q.operation='deploy' AND q.status='failed' AND q."completedAt" IS NOT NULL AND q."errorCode"='HOSTED_RESUME_REVIEW_REQUIRED' AND q."sourceVersion"=o."targetSourceVersion" AND q.meta->>'ownerId'=o."requestedByOwnerId" AND q.meta->>'operationId'=o.id AND q.meta->>'objectSha256'=o."targetObjectSha256")),false) AS eligible,
 encode(sha256(convert_to(jsonb_build_array(to_jsonb(o)-'supersededAt'-'supersededBy',to_jsonb(r)-'updatedAt',to_jsonb(b),to_jsonb(h),to_jsonb(q))::text,'UTF8')),'hex') AS fingerprint
 FROM public."BuildHostedPublicationOperation" o
 LEFT JOIN public."BuildRun" r ON r.id='hosted-command:'||encode(sha256(convert_to(o."buildProjectId",'UTF8')),'hex')
 LEFT JOIN public."BuildRun" b ON b.id='hosted-db:'||o.id
 LEFT JOIN public."BuildHostedActivation" h ON h."buildProjectId"=o."buildProjectId"
 LEFT JOIN public."BuildRun" q ON q.id='hosted-resume:'||o.id
 WHERE o."completedAt" IS NULL AND to_jsonb(o)->>'supersededBy' IS NULL ORDER BY o."buildProjectId",o.id LIMIT 129""" % (generation,metadata_generation,selection)



def retained_cte():
    # Exact committed selection identities in the same MVCC snapshot; never a
    # route grant.
    return """SELECT a."buildProjectId" AS project_id, jsonb_build_object('operationId',o.id,'deploymentId',d.id,'fence',a.generation::text,'sourceVersion',d."sourceVersion",'artifactHash',d."artifactHash",'objectSha256',d."providerRef",'activatedAt',a."activationToken",'hostname',h.hostname) || CASE WHEN ready.n=0 THEN '{}'::jsonb ELSE jsonb_build_object('customHostnames',ready.names,'redirectCustomHostname',CASE WHEN ready.n=2 AND COALESCE(to_jsonb(p)->>'redirectCustomDomains','true')='true' THEN CASE WHEN to_jsonb(p)->>'primaryCustomHostname' IS NULL THEN ready.default_primary WHEN ready.names ? (to_jsonb(p)->>'primaryCustomHostname') THEN to_jsonb(p)->>'primaryCustomHostname' ELSE NULL END ELSE NULL END) END || CASE WHEN jsonb_typeof(to_jsonb(p)->'domainRedirects')='array' THEN jsonb_build_object('domainRedirects',redirects.rules) ELSE '{}'::jsonb END AS identity,
 encode(sha256(convert_to((jsonb_build_array(to_jsonb(a),to_jsonb(d),to_jsonb(o),to_jsonb(h),CASE WHEN COALESCE(to_jsonb(p)->>'redirectCustomDomains','true')='true' AND to_jsonb(p)->>'primaryCustomHostname' IS NULL AND cd.n<=1 THEN cd.domains->0 ELSE jsonb_build_object('domains',cd.domains,'primary',to_jsonb(p)->>'primaryCustomHostname','redirect',COALESCE(to_jsonb(p)->>'redirectCustomDomains','true')) END) || CASE WHEN jsonb_typeof(to_jsonb(p)->'domainRedirects')='array' THEN jsonb_build_array(to_jsonb(p)->'domainRedirects') ELSE '[]'::jsonb END)::text,'UTF8')),'hex') AS fingerprint
 FROM public."BuildHostedActivation" a
 JOIN public."BuildDeployment" d ON d.id=a."deploymentId" AND d."buildProjectId"=a."buildProjectId"
 JOIN public."BuildHostedPublicationOperation" o ON o."buildProjectId"=a."buildProjectId" AND o."expectedGeneration"=a.generation-1 AND o."completedAt" IS NOT NULL AND o.action IN ('publish','rollback') AND o."targetDeploymentId"=d.id AND o."targetSourceVersion"=d."sourceVersion" AND o."targetArtifactHash"=d."artifactHash" AND o."targetObjectSha256"=d."providerRef" AND o."activationToken"=a."activationToken"
 JOIN public."BuildHostedHostname" h ON h."buildProjectId"=a."buildProjectId" AND h.hostname=d.hostname
 JOIN public."BuildProject" p ON p.id=a."buildProjectId"
 JOIN public."CodeProject" cp ON cp.id=p."codeProjectId" AND cp."ownerId"=o."requestedByOwnerId"
 LEFT JOIN LATERAL (SELECT count(*) n,COALESCE(jsonb_agg(to_jsonb(r) ORDER BY r.hostname),'[]'::jsonb) domains,COALESCE(bool_or(r."operationStatus"='pending'),false) pending FROM public."BuildCustomDomain" r WHERE r."buildProjectId"=p.id) cd ON true
 LEFT JOIN LATERAL (SELECT count(*) n,COALESCE(jsonb_agg(r.hostname ORDER BY r.hostname COLLATE "C"),'[]'::jsonb) names,COALESCE(min(r.hostname) FILTER (WHERE r.hostname LIKE 'www.%'),min(r.hostname)) default_primary FROM public."BuildCustomDomain" r WHERE r."buildProjectId"=p.id AND r."ownerId"=cp."ownerId" AND r."removedAt" IS NULL AND r."providerStatus"='active' AND r."sslStatus"='active' AND r."operationStatus"='succeeded' AND r."operationKind" IN ('create','reconcile')) ready ON true
 LEFT JOIN LATERAL (SELECT COALESCE(jsonb_agg(r.value ORDER BY (r.value->>0) COLLATE "C"),'[]'::jsonb) rules FROM jsonb_array_elements(CASE WHEN jsonb_typeof(to_jsonb(p)->'domainRedirects')='array' THEN to_jsonb(p)->'domainRedirects' ELSE '[]'::jsonb END) r(value)
  WHERE (r.value->>0=h.hostname OR ready.names ? (r.value->>0)) AND ((r.value->>2='project' AND (r.value->>1=h.hostname OR ready.names ? (r.value->>1))) OR (r.value->>2='external' AND r.value->>1<>h.hostname AND NOT (ready.names ? (r.value->>1))))) redirects ON true
 WHERE p.status<>'archived' AND cp."archivedAt" IS NULL AND a.generation>0 AND NOT cd.pending AND d.environment='production' AND d.provider='zoebuild-hosted-runtime-v1' AND d.kind='tanstack-runtime-v1' AND d.status='ready'
 ORDER BY a."buildProjectId" LIMIT 129"""


def pending_workload_sql(workload_sql):
    # A single read-only statement observes counts and exact durable intents in
    # the same PostgreSQL snapshot. No external identifiers are interpolated.
    return "WITH pending AS ("+pending_cte()+") SELECT json_build_object('workloads',("+workload_sql+"),'pending',COALESCE((SELECT json_agg(pending ORDER BY project_id,operation_id) FROM pending),'[]'::json))"


def pending_workload_evidence(sample,reviewed):
    need(isinstance(sample,dict) and set(sample)=={'workloads','pending'},'ROUTINE_PENDING_WORKLOAD_FORMAT')
    counts=sample['workloads'];rows=sample['pending']
    need(isinstance(counts,dict) and set(counts)==COUNTS and all(type(n) is int and n>=0 for n in counts.values()),'ROUTINE_PENDING_WORKLOAD_COUNTERS')
    need(isinstance(rows,list) and len(rows)==counts['pending_publications']==len(reviewed),'ROUTINE_PENDING_PUBLICATION_COUNT_DRIFT')
    evidence={}
    for row in rows:
        need(isinstance(row,dict) and set(row)=={'project_id','operation_id','eligible','fingerprint'},'ROUTINE_PENDING_PUBLICATION_FORMAT')
        project=row['project_id'];operation=row['operation_id'];digest=row['fingerprint']
        need(isinstance(project,str) and project not in evidence and reviewed.get(project)==operation and row['eligible'] is True and isinstance(digest,str) and HEX.fullmatch(digest),'ROUTINE_PENDING_PUBLICATION_NOT_DORMANT')
        evidence[project]={'operationId':operation,'sha256':digest}
    need(set(evidence)==set(reviewed),'ROUTINE_PENDING_PUBLICATION_SCOPE_DRIFT')
    return counts,evidence



def retained_prebuild_cte():
    # A terminal build failure is not a live publication writer. Require the
    # exact command/owner/source, no retry, no activation or downstream claim,
    # and no unreconciled isolated allocation. Do not change the original
    # dormant-intent predicate used to authorize hosted-runtime replacement.
    return """SELECT o.id AS operation_id
 FROM public."BuildHostedPublicationOperation" o
 JOIN public."BuildRun" r ON r.id='hosted-command:'||encode(sha256(convert_to(o."buildProjectId",'UTF8')),'hex')
 JOIN public."BuildProject" p ON p.id=o."buildProjectId"
 JOIN public."CodeProject" cp ON cp.id=p."codeProjectId"
 LEFT JOIN public."BuildHostedActivation" h ON h."buildProjectId"=o."buildProjectId"
 WHERE o."completedAt" IS NULL AND to_jsonb(o)->>'supersededBy' IS NULL
 AND o.action='publish' AND o."activationToken" IS NULL AND o."targetSourceVersion">0
 AND o."expectedGeneration"=COALESCE(h.generation,0) AND cp."ownerId"=o."requestedByOwnerId"
 AND r."buildProjectId"=o."buildProjectId" AND r.provider='zoebuild-hosted-publication-command-v1' AND r.operation='deploy'
 AND r.status='failed' AND r."completedAt" IS NOT NULL
 AND r."errorCode"='HOSTED_PUBLICATION_PRODUCTION_BUILD_UNCONFIRMED'
 AND r.summary='Publication requires reconciliation; no preparation replay'
 AND r."sourceVersion"=o."targetSourceVersion" AND r.meta->>'kind'=r.provider
 AND r.meta->>'projectId'=o."buildProjectId" AND r.meta->>'ownerId'=o."requestedByOwnerId"
 AND r.meta->>'operationId'=o.id AND r.meta->>'expectedGeneration'=o."expectedGeneration"::text
 AND r.meta->>'sourceVersion'=o."targetSourceVersion"::text AND r.meta->>'snapshotSha256' ~ '^[a-f0-9]{64}$'
 AND NOT EXISTS(SELECT 1 FROM public."BuildRun" q WHERE q.id IN ('hosted-db:'||o.id,'hosted-runtime:'||o.id,'hosted-resume:'||o.id)
     OR (q."buildProjectId"=o."buildProjectId" AND q.id<>r.id AND q.meta->>'operationId'=o.id AND q.status IN ('queued','running')))
 AND NOT EXISTS(SELECT 1 FROM public."BuildResource" b WHERE b."buildProjectId"=o."buildProjectId"
    AND b.provider='zoebuild-independent-postgres-v1' AND b.type::text='database' AND b.status<>'deleted'
    AND b.config ? 'publicationOperationId')"""


def passive_publication_ctes():
    # One definition for ingress retirement and the retained release fences.
    # This is not the first-publication admission or supersession predicate.
    return "WITH retained AS ("+retained_cte()+"), pending AS ("+pending_cte()+"), prebuild AS ("+retained_prebuild_cte()+"), retained_updates AS ("+pending_cte(retained_update=True)+"), passive AS (SELECT operation_id FROM pending WHERE eligible UNION SELECT operation_id FROM prebuild UNION SELECT operation_id FROM retained_updates WHERE eligible) "


def passive_pending_sql():return passive_publication_ctes()+"SELECT count(*) FROM passive"


def retained_workload_sql(workload_sql):
    # All counts and evidence come from one read-only MVCC statement.
    # Retain committed selections; only subtract individually proved passive
    # intents. Unknown pending operations remain visible as busy.
    return passive_publication_ctes()+"SELECT json_build_object('workloads',("+workload_sql+"),'retained',COALESCE((SELECT json_agg(retained ORDER BY project_id) FROM retained),'[]'::json),'passive_pending',(SELECT count(*) FROM passive))"


def retained_workload_evidence(sample):
    need(isinstance(sample,dict) and set(sample)=={'workloads','retained','passive_pending'},'ROUTINE_RETAINED_WORKLOAD_FORMAT')
    counts=sample['workloads'];rows=sample['retained'];evidence={}
    need(isinstance(counts,dict) and set(counts)==COUNTS and all(type(n) is int and n>=0 for n in counts.values()),'ROUTINE_RETAINED_WORKLOAD_COUNTERS')
    passive=sample['passive_pending']
    need(type(passive) is int and 0<=passive<=counts['pending_publications'],'ROUTINE_RETAINED_PENDING_COUNT')
    need(isinstance(rows,list) and len(rows)==counts['active_hosted_selections']<=128,'ROUTINE_RETAINED_SELECTION_COUNT')
    for row in rows:
        need(isinstance(row,dict) and set(row)=={'project_id','identity','fingerprint'},'ROUTINE_RETAINED_SELECTION_FORMAT')
        project=row['project_id'];identity=row['identity'];fingerprint=row['fingerprint']
        need(isinstance(project,str) and re.fullmatch(r'[A-Za-z0-9_-]{4,128}',project) and project not in evidence and isinstance(fingerprint,str) and HEX.fullmatch(fingerprint),'ROUTINE_RETAINED_SELECTION_ID')
        from renewal_control_transition import route_identity_fields
        route_identity_fields(identity)
        need(all(isinstance(identity[k],str) and re.fullmatch(r'[A-Za-z0-9_-]{4,128}',identity[k]) for k in ('operationId','deploymentId')) and all(isinstance(identity[k],str) and HEX.fullmatch(identity[k]) for k in ('artifactHash','objectSha256')) and isinstance(identity['fence'],str) and re.fullmatch(r'[1-9][0-9]{0,18}',identity['fence']) and type(identity['sourceVersion']) is int and identity['sourceVersion']>0 and isinstance(identity['activatedAt'],str) and re.fullmatch(r'[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{6}\+00:00',identity['activatedAt']) and isinstance(identity['hostname'],str) and re.fullmatch(r'[a-z0-9.-]{1,253}',identity['hostname']),'ROUTINE_RETAINED_IDENTITY')
        evidence[project]={'identity':identity,'sha256':fingerprint}
    return counts,evidence


def retained_aware_idle(counts,evidence,passive_pending=0):
    # The original counts remain intact for audit. Only committed selections
    # and freshly observed passive publications may be excluded from idle.
    return (isinstance(evidence,dict) and type(counts.get('active_hosted_selections')) is int
            and counts['active_hosted_selections']==len(evidence)
            and type(passive_pending) is int and 0<=passive_pending<=counts['pending_publications']
            and idle(dict(counts,active_hosted_selections=0,pending_publications=counts['pending_publications']-passive_pending)))


def retained_active(evidence):return {k:v['identity'] for k,v in evidence.items()}

def require_retained_peer(evidence,active):
    need(isinstance(active,dict) and active==retained_active(evidence),'ROUTINE_RETAINED_CROSS_HOST_MISMATCH')


def routine_retained_hosting(c,co,new,doc,handoff=None):
    evidence=doc['evidence'];snapshot=routine_hosting_snapshot(doc)
    if 'retained_hosting' in evidence:
        import hosting_upgrade as hosting
        if handoff is None:
            if evidence.get('renewal_retained_infra') is True:
                import renewal_coordinator as renewal
                need(snapshot is None,'ROUTINE_RENEWAL_HOSTING_SCOPE');renewal.existing_infra(c,new,doc['release'],evidence['retained_hosting'])
            else:need(snapshot is None and hosting.retained_platform_snapshot(c,new)==evidence['retained_hosting'],'ROUTINE_RETAINED_HOSTING_DRIFT')
        else:
            import renewal_coordinator as renewal
            need(snapshot is None,'ROUTINE_RENEWAL_HOSTING_SCOPE');renewal.retained_proof(c,new,doc,handoff)
    elif snapshot is None:co.infra_hosted_idle(new)
    else:co.infra_hosted_idle(new,snapshot)


def reviewed_pending(doc):return doc.get('release',{}).get('hosting_plan',{}).get('pendingPublications')


def routine_workload_idle(co,doc,*,fly_wait=False):
    reviewed=reviewed_pending(doc)
    retained='retained_publications' in doc.get('evidence',{})
    if retained:need(not reviewed,'ROUTINE_RETAINED_AND_HOSTING_PLAN')
    if not retained and not reviewed and not fly_policy(doc):return idle(co.workloads())
    query=retained_workload_sql(co.WORKLOAD_SQL) if retained else pending_workload_sql(co.WORKLOAD_SQL) if reviewed else co.WORKLOAD_SQL
    if fly_policy(doc):query=fly_workload_sql(query)
    sql="BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SET LOCAL statement_timeout='20s'; SET LOCAL lock_timeout='3s'; "+query+"; ROLLBACK;"
    sample=json.loads(co.admin(sql))
    if fly_policy(doc):sample,fly=fly_workload_sample(sample)
    if retained:
        counts,evidence=retained_workload_evidence(sample)
        need(evidence==doc['evidence']['retained_publications'],'ROUTINE_RETAINED_PUBLICATION_DRIFT')
    elif reviewed:
        counts,evidence=pending_workload_evidence(sample,reviewed)
        need(evidence==doc['evidence']['pending_publication_evidence'],'ROUTINE_PENDING_PUBLICATION_JOURNAL_DRIFT')
    else:counts=sample
    if fly_policy(doc):counts=fly_adjusted_counts(counts,fly)
    def acceptable(v):
        if retained:return retained_aware_idle(v,evidence,sample['passive_pending'])
        return pending_aware_idle(v,reviewed)
    if not fly_wait:return acceptable(counts)
    if acceptable(counts):return 'idle'
    return 'fly-only' if counts['inflight_fly']>0 and acceptable(dict(counts,inflight_fly=0)) else 'busy'


def routine_wait_fly_observation(co,doc,ready,error):
    # Only repeat read-only observations on a receipt that retained Fly work.
    # No lease is changed, and an active/invalid journal is never treated as idle.
    if ready:return
    need(fly_policy(doc) and doc['evidence']['fly_retained_sample']>0,error)
    deadline=time.monotonic()+20
    while True:
        state=routine_workload_idle(co,doc,fly_wait=True)
        if state=='idle':return
        need(state=='fly-only' and time.monotonic()<deadline,error)
        time.sleep(.5)


def routine_hosting_snapshot(doc):
    plan=doc.get('release',{}).get('hosting_plan')
    if plan is None:return None
    details=doc['evidence']['hosting_plan'];snapshot=details['admission_snapshot']
    need(details['upgrade_mode']=='admission-only-controller' and isinstance(snapshot,dict) and sha(canonical(snapshot))==plan['admission_snapshot_sha256'],'ROUTINE_HOSTING_SNAPSHOT_DRIFT')
    need(not snapshot or plan.get('pendingPublications'),'ROUTINE_HOSTING_PENDING_REVIEW_REQUIRED')
    if plan.get('pendingPublications'):need(set(snapshot)==set(plan['pendingPublications']),'ROUTINE_HOSTING_PENDING_PROJECT_DRIFT')
    return snapshot


def validate_plan(doc,s,pin,cfg):
    need(HEX.fullmatch(pin) and sha(canonical(doc))==pin and doc['schema']==1 and doc['scope']==s and all(doc[k]==cfg[k] for k in ('baseline_code','prepare_tool_sha256','baseline_revision','release','candidate_image')) and doc['worker_release_check']=='passed' and doc['activation_authorized'] is False and set(doc['ledger'])=={'applied','pending'} and type(doc['ledger']['applied']) is int and doc['ledger']['applied']>=0 and doc['ledger']['pending']==[] and HEX.fullmatch(doc['prisma_schema_sha256']),'APP_ACTIVATION_PLAN_IDENTITY')
    need(tuple(x['name'] for x in doc['services'])==TARGETS,'APP_ACTIVATION_SERVICE_SCOPE')
    need(all(x['candidate_image']==cfg['candidate_image'] and x['rollback_image']==doc['rollback_image'] and HEX.fullmatch(x['old_container_id']) for x in doc['services']),'APP_ACTIVATION_IMAGE_SCOPE')
    need(idle(doc['workloads_sample']),'APP_ACTIVATION_PREPARED_WORKLOAD_NOT_IDLE')

def context(s,pin,cfg):
    need(set(cfg)=={'baseline_code','prepare_tool_sha256','baseline_revision','release','candidate_image'} and all(isinstance(v,str) for v in cfg.values()) and all(HEX.fullmatch(cfg[k]) for k in ('baseline_code','prepare_tool_sha256')) and all(re.fullmatch('[a-f0-9]{40}',cfg[k]) for k in ('baseline_revision','release')) and cfg['baseline_revision']!=cfg['release'] and re.fullmatch(r'ghcr\.io/jhector1/zoeskoul-zoebuild@sha256:[a-f0-9]{64}',cfg['candidate_image']),'APP_ACTIVATION_RELEASE_ARGUMENTS')
    baseline_code=cfg['baseline_code']
    scope_ok(s);need(os.geteuid()==0 and HEX.fullmatch(pin),'APP_ACTIVATION_ROOT_OR_PLAN');os.umask(0o077)
    d=BASE/'runs'/s['run_id'];code=d/('cutover-code-'+baseline_code)
    for q in (BASE,BASE/'runs',d,code):safe(q,True)
    p=code/'package.zip';safe(p);raw=p.read_bytes();need(sha(raw)==baseline_code,'APP_ACTIVATION_BASE_CODE')
    with zipfile.ZipFile(io.BytesIO(raw)) as z:
        names=z.namelist();need(len(names)==len(set(names)) and 'cutover_coordinator.py' in names and all(re.fullmatch('[a-z_]+[.]py',n) for n in names) and set(q.name for q in code.iterdir())==set(names)|{'package.zip'},'APP_ACTIVATION_BASE_INVENTORY')
        for n in names:safe(code/n);need((code/n).read_bytes()==z.read(n),'APP_ACTIVATION_BASE_MODULE')
    sys.path.insert(0,str(code));import cutover_coordinator as co
    d,m,oldplan,_,_=co.installed(s,baseline_code,'web');need(m['SHA']==cfg['baseline_revision'],'APP_ACTIVATION_BASELINE_REVISION');co.require_approval(d,s,baseline_code)
    state=co.load_state(d,'web',s,baseline_code);need(state['status']=='technical-activation-passed' and not co.unit_active(co.unit(s,'web','deploy',baseline_code)),'APP_ACTIVATION_BASE_NOT_TERMINAL')
    p=d/('application-update-plan-'+pin+'.json');safe(p);doc=co.read(p);validate_plan(doc,s,pin,cfg)
    need(co.c.file_digest(co.journal_path(d,'web',baseline_code))==doc['baseline_journal_sha256'] and doc['rollback_image']==m['IMAGES']['app'],'APP_ACTIVATION_BASE_JOURNAL')
    new=copy.deepcopy(m);new['SHA']=cfg['release'];new['IMAGES']['app']=cfg['candidate_image'];new['CONFIGS']['web']=doc['config_sha256']
    for svc in doc['services']:
        name=svc['name'];events=[e['details']['id'] for e in state['events'] if e['event']=='docker-health-passed' and e['details'].get('service')==name and e['details'].get('mode')=='candidate'];need(events==[svc['old_container_id']],'APP_ACTIVATION_OLD_ID')
        base=co.service(oldplan,name);overlay=co.attempt_prefix(d,baseline_code).with_suffix('.overlays')/(name+'-candidate.json')
        need(svc['old_image_id']==base['candidate_image_id'] and svc['compose_files']==base['compose_files']+[str(overlay)] and svc['project']==base['project'] and svc['service']==base['service'] and svc['working_directory']==base['working_directory'],'APP_ACTIVATION_COMPOSE_SCOPE')
        new['SERVICES'][name].update(id=svc['old_container_id'],image_id=svc['old_image_id'],compose_config_files=','.join(svc['compose_files']))
    return co,d,m,new,oldplan,doc,state

def infra(co,s,new,doc):
    r=co.rpc(s,doc['baseline_code'],'cutover-status');need(r['status']=='opened' and r['systemd_active'] is False,'APP_ACTIVATION_INFRA_NOT_OPEN');co.c.configure(new)
def ledger(co,new,oldplan,doc):
    co.c.configure(new);co.db_identity(new);expected,_=co.rehearsal.candidate_migrations(co.c,new,oldplan)
    need(co.a.ledger_compare(expected,json.loads(co.admin(co.rehearsal.LEDGER)),[])==doc['ledger'],'APP_ACTIVATION_LEDGER_CHANGED')
def checkpoint(co):
    v=json.loads(co.admin(CHECKPOINT_SQL));need(set(v)=={'count','fingerprint'} and type(v['count']) is int and v['count']>=0 and re.fullmatch('[0-9a-f]{32}',v['fingerprint']),'APP_ACTIVATION_CHECKPOINT_FORMAT');return v

def preflight(co,d,m,new,oldplan,doc,state,s):
    c=co.c;infra(co,s,new,doc);co.engine.health('web');co.shared_health();co.ops.verify_files(c,doc);ledger(co,new,oldplan,doc)
    need(idle(co.workloads()),'APP_ACTIVATION_WORKLOAD_NOT_IDLE')
    for svc in doc['services']:
        row,_,_=c.checked_config(svc['name']);need(svc['name']!=WEB or row['HostConfig']['RestartPolicy']=={'Name':'unless-stopped','MaximumRetryCount':0},'APP_ACTIVATION_BASE_RESTART_POLICY');co.ops.exact_service(c,doc,svc,'candidate');co.ops.exact_service(c,doc,svc,'rollback')
    signer=co.candidate_row(oldplan,co.SIGNER);ids=[e['details']['id'] for e in state['events'] if e['event']=='docker-health-passed' and e['details'].get('service')==co.SIGNER];need(ids==[signer['Id']],'APP_ACTIVATION_SIGNER_DRIFT')
    receiver=co.old_row(m,co.RECEIVER);need(receiver['State']['Running'],'APP_ACTIVATION_RECEIVER_DRIFT')
    w=co.old_row(new,WORKER);need(w['Config'].get('Entrypoint')==['node','scripts/zoebuild-generation-worker.cjs'] and w['Config'].get('Cmd')==['--run'],'APP_ACTIVATION_WORKER_ENTRYPOINT')
    js="const s=require('fs').readFileSync('scripts/zoebuild-generation-worker.cjs','utf8');if(!s.includes('SIGTERM')||!s.includes('ZOEBUILD_GENERATION_WORKER=STOPPED')||!s.includes('await worker.stop()'))process.exit(1)"
    co.command(c.D+['exec',w['Id'],'node','-e',js],20)
    return signer['Id'],receiver['Id']

def unit(pin):return 'zoebuild-application-update-'+pin[:24]
def journal(d,pin):return d/('application-update-'+pin+'.json')
def state_for(d,pin,s,tool):
    p=journal(d,pin)
    if not p.exists():return {'schema':1,'scope':s,'plan_sha256':pin,'tool_sha256':tool,'status':'new','events':[]}
    safe(p);v=json.loads(p.read_text());need(v['scope']==s and v['plan_sha256']==pin and v['tool_sha256']==tool and isinstance(v['events'],list),'APP_ACTIVATION_JOURNAL_SCOPE');return v

def update(co,d,m,new,oldplan,doc,base,s,pin,record):
    c=co.c;signer,receiver=preflight(co,d,m,new,oldplan,doc,base,s);record('preflight-passed')
    before=c.snapshot(c.D);old_ids={x['old_container_id'] for x in doc['services']};unchanged={k:v for k,v in before.items() if k not in old_ids|{receiver}}
    record('maintenance-started');co.stop_old(new,WEB,record)
    deadline=time.monotonic()+180
    while not idle(co.workloads()):need(time.monotonic()<deadline,'APP_ACTIVATION_DRAIN_TIMEOUT');time.sleep(3)
    co.stop_old(new,WORKER,record)
    # Fence the retained receiver while its private authority is unavailable;
    # restart the exact same container, never recreate it.
    policy=co.stop_old(m,co.RECEIVER,record);co.stop_old(new,AUTH,record)
    need(all(co.stopped(co.old_row(new,n)) for n in TARGETS) and co.stopped(co.old_row(m,co.RECEIVER)) and idle(co.workloads()),'APP_ACTIVATION_FENCE')
    retained=checkpoint(co);record('checkpoint-fingerprint-before',retained)
    ledger(co,new,oldplan,doc);record('fresh-backup-intent');backup=co.engine.verify_backup('web',c.backup('web'));record('fresh-backup-verified',{'backup':backup})
    overlay=d/('application-update-'+pin+'.overlays')
    if not overlay.exists():overlay.mkdir(mode=0o700)
    safe(overlay,True)
    def fence():
        co.shared_health();r=c.inspect(c.D,'container',WEB);need(not r['State']['Running'] and not r['State'].get('Restarting',False),'APP_ACTIVATION_PUBLIC_NOT_FENCED');need(c.inspect(c.D,'container',co.SIGNER)['Id']==signer,'APP_ACTIVATION_SIGNER_DRIFT')
        # RPC resets checks configuration to the historical manifest.
        infra(co,s,new,doc)
    ids={}
    for svc in doc['services']:
        name=svc['name'];cid=co.ops.recreate_stopped(c,doc,svc,overlay,'candidate',fence,record);ids[name]=cid
        if name!=WEB:co.ops.start_prepared(c,doc,svc,cid,'candidate',fence,record)
    co.restart_receiver(m,policy,record);fence();need(idle(co.workloads()) and checkpoint(co)==retained,'APP_ACTIVATION_CHECKPOINT_OR_WORKLOAD_CHANGED');record('checkpoint-preserved',retained)
    ledger(co,new,oldplan,doc)
    for name in (AUTH,WORKER):
        row=c.inspect(c.D,'container',name);need(row['Id']==ids[name] and row['State']['Running'] and row['State']['Health']['Status']=='healthy','APP_ACTIVATION_DEPENDENCY_HEALTH')
    svc=doc['services'][-1];row=c.inspect(c.D,'container',WEB);restart=row['HostConfig']['RestartPolicy'];need(restart['Name']=='unless-stopped' and restart['MaximumRetryCount']==0,'APP_ACTIVATION_WEB_RESTART_POLICY');record('web-restart-policy-intent',{'id':ids[WEB],'policy':restart});co.command(c.D+['update','--restart=no',ids[WEB]],30)
    co.ops.start_prepared(c,doc,svc,ids[WEB],'candidate',fence,record)
    co.engine.health('web');co.shared_health();infra(co,s,new,doc)
    after=c.snapshot(c.D);need({k:v for k,v in after.items() if k not in set(ids.values())|{receiver}}==unchanged,'APP_ACTIVATION_UNRELATED_CONTAINER_CHANGED')
    need(c.inspect(c.D,'container',co.RECEIVER)['Id']==receiver and c.inspect(c.D,'container',co.RECEIVER)['HostConfig']['RestartPolicy']==policy,'APP_ACTIVATION_RECEIVER_RESTART_DRIFT')
    co.command(c.D+['update','--restart=unless-stopped',ids[WEB]],30);need(c.inspect(c.D,'container',WEB)['HostConfig']['RestartPolicy']==restart,'APP_ACTIVATION_RESTART_POLICY_DRIFT')
    record('web-restart-policy-restored',{'id':ids[WEB],'policy':restart});record('technical-health-passed',{'checkpoint_preserved_before_web_open':True,'migrations_applied':0,'customer_acceptance':False,'rollback_compatibility_verified':False,'cleanup_performed':False});return ids

# Small root launcher checks the uploaded module bytes before execution. The
# detached job uses the same root-owned, hash-checked module, not Mac/SSH stdin.
LOADER=r'''import base64,hashlib,os,pathlib,stat,sys
path,pin,scope,plan,action,release_json=sys.argv[1:];p=pathlib.Path(path);s=p.lstat();assert os.geteuid()==0 and stat.S_ISREG(s.st_mode) and s.st_uid==0 and not s.st_mode&0o077
raw=p.read_bytes();assert hashlib.sha256(raw).hexdigest()==pin
g={'__name__':'app_update_activation'};exec(compile(raw,str(p),'exec'),g);g['entry'](scope,plan,action,pin,p,release_json)'''
UPLOAD=r'''import base64,hashlib,json,os,pathlib,re,stat,sys
scope,plan,action,pin,encoded,release_json=sys.argv[1:];s=json.loads(scope);assert os.geteuid()==0 and action in ('submit','status') and all(re.fullmatch('[a-f0-9]{64}',v) for v in (s['run_id'],plan,pin));os.umask(0o077)
d=pathlib.Path('/var/lib/zoebuild-deploy/runs')/s['run_id']
for q in (d.parent.parent,d.parent,d):
 st=q.lstat();assert stat.S_ISDIR(st.st_mode) and st.st_uid==0 and not st.st_mode&0o077
raw=base64.b64decode(encoded,validate=True);assert hashlib.sha256(raw).hexdigest()==pin
p=d/('application-update-tool-'+pin+'.py')
if not p.exists():
 fd=os.open(p,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
 with os.fdopen(fd,'wb') as f:f.write(raw);f.flush();os.fsync(f.fileno())
 fd=os.open(d,os.O_DIRECTORY);os.fsync(fd);os.close(fd)
st=p.lstat();assert stat.S_ISREG(st.st_mode) and st.st_uid==0 and not st.st_mode&0o077 and p.read_bytes()==raw
g={'__name__':'app_update_activation'};exec(compile(raw,str(p),'exec'),g);g['entry'](scope,plan,action,pin,p,release_json)'''

def entry(scope_json,pin,action,tool,path,release_json):
    s=json.loads(scope_json);co,d,m,new,oldplan,doc,base=context(s,pin,json.loads(release_json));p=journal(d,pin)
    if action=='status':
        v=state_for(d,pin,s,tool);active=co.unit_active(unit(pin));v['systemd_active']=active
        if v['status'] in ('submitted','running') and not active:v['status']='interrupted-or-inactive'
        print(json.dumps(v,indent=2,sort_keys=True),flush=True);return
    if action=='submit':
        fd=co.engine.lock(BASE/'deployment.lock')
        try:
            v=state_for(d,pin,s,tool);need(v['status']=='new' and not co.unit_active(unit(pin)),'APP_ACTIVATION_PRIOR_ATTEMPT_REVIEW');preflight(co,d,m,new,oldplan,doc,base,s)
            v.update(status='submitted',started=co.now());co.save(p,v)
            try:co.command(['systemd-run','--no-block','--collect','--unit='+unit(pin),'--property=Type=exec','--property=UMask=0077','--property=RuntimeMaxSec=1800','/usr/bin/python3','-I','-B','-c',LOADER,str(path),tool,scope_json,pin,'run',release_json],20)
            except BaseException:v.update(status='blocked',error='SUBMISSION_OUTCOME_REVIEW');co.save(p,v);raise
            print('DURABLE_APPLICATION_UPDATE_SUBMITTED='+unit(pin),flush=True)
        finally:os.close(fd)
        return
    need(action=='run','APP_ACTIVATION_ACTION');import fcntl
    fd=os.open(BASE/'deployment.lock',os.O_RDWR|os.O_CREAT|os.O_NOFOLLOW,0o600);fcntl.flock(fd,fcntl.LOCK_EX)
    try:
        v=state_for(d,pin,s,tool);need(v['status']=='submitted','APP_ACTIVATION_SUBMISSION_STATE');v['status']='running';co.save(p,v)
        def record(name,details=None):v['events'].append({'time':co.now(),'event':name,'details':details or {}});co.save(p,v);print('APP_UPDATE_EVENT='+name,flush=True)
        try:
            ids=update(co,d,m,new,oldplan,doc,base,s,pin,record);v.update(status='technical-activation-passed',finished=co.now(),candidate_containers=ids,customer_acceptance=False,rollback_compatibility_verified=False,cleanup_performed=False);co.save(p,v)
        except BaseException as e:
            error=str(e) if isinstance(e,RuntimeError) and re.fullmatch('[A-Z0-9_:.-]+',str(e)) else type(e).__name__;v.update(status='blocked',error=error,finished=co.now());co.save(p,v);raise RuntimeError(error) from None
    finally:os.close(fd)

def local(engine,m,receipt,web,infra_plan,pin,action,revision,reference):
    import application_update as prep
    need(HEX.fullmatch(pin),'APP_ACTIVATION_PLAN_PIN')
    s,cfg=prep.release_context(engine,m,receipt,web,infra_plan,revision,reference);scope_ok(s)
    if action=='submit':
        prep.source_checkout(cfg)
        prep.prepare_remote(engine,m,s,cfg,'infra')
    cfg['prepare_tool_sha256']=sha(P(prep.__file__).read_bytes())
    source=P(__file__).read_bytes();args=(canonical(s).decode(),pin,action,sha(source),base64.b64encode(source).decode(),canonical(cfg).decode());engine.ssh(m,'web','sudo /usr/bin/python3 -I -B -c '+shlex.quote(UPLOAD)+' '+' '.join(shlex.quote(x) for x in args))

def selftest():
    compile(LOADER,'loader','exec');compile(UPLOAD,'upload','exec');v={k:0 for k in COUNTS};v['checkpoints']=1;assert idle(v);assert not idle(dict(v,running_runs=1));assert not idle(dict(v,checkpoints=-1));assert not idle(dict(v,queued_runs=False));assert not idle(dict(v,extra=0));assert not idle({k:0 for k in COUNTS-{'inflight_media'}})
    plan_pin='a'*64;assert unit(plan_pin)=='zoebuild-application-update-'+'a'*24;print('APPLICATION_UPDATE_ACTIVATION_SELF_TEST=PASS (strict workload gates, checkpoint retention, bootstrap syntax, exact unit; no host access)')
    scope={'schema':1,'run_id':'a'*64,'manifest_sha256':'b'*64,'web_plan':'c'*64,'infra_plan':'d'*64}
    cfg={'baseline_revision':'a'*40,'release':'b'*40,'baseline_code':'e'*64,'prepare_tool_sha256':'f'*64,'candidate_image':'ghcr.io/jhector1/zoeskoul-zoebuild@sha256:'+'1'*64}
    proof=dict(cfg,schema=1,scope=scope,worker_release_check='passed',activation_authorized=False,ledger={'applied':201,'pending':[]},prisma_schema_sha256='2'*64,rollback_image='old',workloads_sample=v,services=[{'name':n,'candidate_image':cfg['candidate_image'],'rollback_image':'old','old_container_id':'3'*64} for n in TARGETS])
    pin=sha(canonical(proof));validate_plan(proof,scope,pin,cfg)
    def reject(doc,scope,pin,cfg):
        try:validate_plan(doc,scope,pin,cfg)
        except RuntimeError:return
        raise AssertionError('release plan must be rejected')
    reject(proof,scope,'0'*64,cfg)
    for k,value in (('baseline_code','0'*64),('prepare_tool_sha256','0'*64),('release','c'*40),('candidate_image','wrong')):reject(proof,scope,pin,dict(cfg,**{k:value}))
    wrong=dict(proof,ledger={'applied':201,'pending':['unapplied']});reject(wrong,scope,sha(canonical(wrong)),cfg)
    print('APPLICATION_UPDATE_DYNAMIC_PLAN_SELF_TEST=PASS (arbitrary migration count, six identity and pending migration negatives)')
    # Exercise the real orchestration function with a mocked daemon and DB.
    from types import SimpleNamespace as NS
    from unittest.mock import patch
    import tempfile
    def simulate(drift=False,failed_health=False):
        rec='receiver';sig='signer';policy={'Name':'unless-stopped','MaximumRetryCount':0};rows={}
        names=(*TARGETS,rec,sig,'shared')
        for n in names:rows[n]={'Id':'old-'+n,'State':{'Running':True,'Health':{'Status':'healthy'}},'HostConfig':{'RestartPolicy':dict(policy)}}
        def snap(_):return {r['Id']:(r['Id'],r['State']['Running']) for r in rows.values()}
        def stop(_,n,record):rows[n]['State']['Running']=False;record('stop',{'name':n});return policy
        def restart(_,p,record):assert p==policy;rows[rec]['State']['Running']=True;record('receiver-restarted')
        def recreate(c,doc,svc,overlay,mode,fence,record):
            fence();n=svc['name'];assert not rows[n]['State']['Running'];rows[n]['Id']='new-'+n;record('create',{'name':n});return rows[n]['Id']
        def start(c,doc,svc,cid,mode,fence,record):
            fence();n=svc['name'];assert rows[n]['Id']==cid;record('start',{'name':n});rows[n]['State']['Running']=True
            if failed_health and n==WORKER:raise RuntimeError('FIXTURE_WORKER_HEALTH')
        def command(args,timeout):
            assert args[0]=='update';r=next(r for r in rows.values() if r['Id']==args[2]);r['HostConfig']['RestartPolicy']={'Name':args[1].split('=')[1],'MaximumRetryCount':0}
        co=NS(c=NS(D=[],snapshot=snap,inspect=lambda d,k,n:rows[n],backup=lambda r:'/fixture'),engine=NS(health=lambda r:None,verify_backup=lambda r,p:p),SIGNER=sig,RECEIVER=rec,shared_health=lambda:None,workloads=lambda:v,stop_old=stop,old_row=lambda m,n:rows[n],stopped=lambda r:not r['State']['Running'],restart_receiver=restart,ops=NS(recreate_stopped=recreate,start_prepared=start),command=command)
        doc={'services':[{'name':n,'old_container_id':'old-'+n} for n in TARGETS]};events=[];record=lambda n,d=None:events.append((n,d or {}));proof={'count':1,'fingerprint':'a'*32}
        with tempfile.TemporaryDirectory() as t,patch(__name__+'.preflight',return_value=('old-'+sig,'old-'+rec)),patch(__name__+'.infra'),patch(__name__+'.ledger'),patch(__name__+'.safe'),patch(__name__+'.checkpoint',side_effect=[proof,dict(proof,fingerprint='b'*32) if drift else proof]):
            try:result=update(co,P(t),{}, {},{},doc,{}, {},plan_pin,record)
            except RuntimeError as e:
                assert (drift and str(e)=='APP_ACTIVATION_CHECKPOINT_OR_WORKLOAD_CHANGED') or (failed_health and str(e)=='FIXTURE_WORKER_HEALTH');assert not rows[WEB]['State']['Running'];assert not any(n=='technical-health-passed' for n,_ in events);return
            assert not drift and not failed_health and result=={n:'new-'+n for n in TARGETS}
            assert [d['name'] for n,d in events if n=='stop']==[WEB,WORKER,rec,AUTH]
            assert [d['name'] for n,d in events if n=='start']==list(TARGETS)
            assert [d['name'] for n,d in events if n=='create']==list(TARGETS)
            assert events[-1][0]=='technical-health-passed'
    simulate();simulate(drift=True);simulate(failed_health=True)
    print('APPLICATION_UPDATE_SEQUENCE_SELF_TEST=PASS (mocked three-service activation, checkpoint drift and failed dependency health block public start)')

# Routine releases use the same peer scope, immutable package, host lock,
# Compose resolver, ledger and admission helpers as the initial cutover.
# The binding is intentionally read-only: a prepared receipt is not a fence.
def routine_scope(m,cfg,pins,tool):
    import coordinator_peer as peer,application_update as app
    policy=cfg.get('runtime_policy',{});post=cfg.get('post_schema_plan')
    managed=bool(post and app.managed_binary_size_plan_matches(post) and policy.get('coordinated_release') and policy.get('shared_web') and policy.get('ingress_signer_image'))
    need(not post or managed or bool(policy.get('redirect_transition') and policy.get('shared_web') and policy.get('ingress_signer_image')),'ROUTINE_POST_SCHEMA_PREPARATION_NOT_BINDABLE')
    need(cfg==app.stage_arguments(cfg['release'],cfg['app'],cfg['runner'],cfg.get('migration_plan'),cfg.get('runtime_policy'),cfg.get('hosting_plan'),cfg.get('post_schema_plan')),'ROUTINE_RELEASE_SCOPE')
    need(set(pins)=={'web','infra'} and all(isinstance(p,str) and HEX.fullmatch(p) for p in pins.values()) and isinstance(tool,str) and HEX.fullmatch(tool),'ROUTINE_PREPARE_PINS')
    mh=sha(canonical(m));identity={'kind':'routine-update-v1','manifest_sha256':mh,'release':cfg,'prepared':pins,'tool_sha256':tool}
    return peer.scope(sha(canonical(identity)),mh,pins['web'],pins['infra'])


def routine_prepared(m,cfg,pins,role):
    import deploy as engine,activation as a,application_update as app
    root=engine.BASE/'update-prepared';a.safe_root(root,True)
    pin=pins[role];need(isinstance(pin,str) and HEX.fullmatch(pin),'ROUTINE_PREPARE_PIN')
    path=root/(pin+'.json');a.safe_root(path);doc=engine.read(path)
    keys={'schema','kind','role','host','baseline_manifest_sha256','release','stage_pins','tool_sha256','component_selected','services','config_sha256','baseline','retained','evidence','activation_authorized'}
    need(set(doc)==keys and sha(canonical(doc))==pin and doc['schema']==1 and doc['kind']=='routine-update-preparation' and doc['role']==role and doc['host']==m['HOSTS'][role][1] and doc['baseline_manifest_sha256']==sha(canonical(m)) and doc['release']==cfg and isinstance(doc['tool_sha256'],str) and HEX.fullmatch(doc['tool_sha256']) and doc['activation_authorized'] is False,'ROUTINE_PREPARE_RECEIPT_IDENTITY')
    app.validate_stage_pins(cfg,doc['stage_pins'])
    key='app' if role=='web' else 'runner';selected=cfg[key] is not None
    names=list(app.planned_names(a,cfg,role))
    all_names=m['WEB_NAMES' if role=='web' else 'INFRA_NAMES']
    need(doc['component_selected'] is selected and [v['name'] for v in doc['services']]==names and set(doc['baseline'])==set(all_names),'ROUTINE_PREPARE_SERVICE_SCOPE')
    need(isinstance(doc['config_sha256'],dict) and all(isinstance(h,str) and HEX.fullmatch(h) for h in doc['config_sha256'].values()),'ROUTINE_PREPARE_CONFIG_HASHES')
    for svc in doc['services']:
        baseline=doc['baseline'][svc['name']]
        need(svc['old_container_id']==baseline['id'] and svc['old_image_id']==baseline['image_id'] and (not selected or svc['candidate_image']==(a.ingress_ref(cfg.get('runtime_policy')) if svc['name']==a.INGRESS_NAME else cfg[key])),'ROUTINE_PREPARE_IMAGE_SCOPE')
    if selected:
        stage=app.read_stage(engine,a,m,cfg,role,doc['stage_pins'][role])
        need(stage['services']==doc['services'] and stage['retained']==doc['retained'] and all(doc['config_sha256'].get(p)==h for p,h in stage['config_sha256'].items()),'ROUTINE_STAGE_PREPARE_DRIFT')
    shared=a.shared_web_settings(cfg.get('runtime_policy')) if role=='web' else None
    candidate=doc['retained'].get('shared_web_candidate')
    need(bool(candidate)==bool(shared),'ROUTINE_SHARED_WEB_PLAN_SCOPE')
    if shared:
        b=doc['baseline'][a.SHARED_WEB_NAME]
        need(candidate['name']==a.SHARED_WEB_NAME and candidate['old_container_id']==b['id'] and candidate['old_image_id']==b['image_id'] and candidate['candidate_image']==shared['image'] and candidate['overlays']['candidate']==a.shared_web_overlay(shared),'ROUTINE_SHARED_WEB_PLAN_IDENTITY')
        need(('credit_funding_review' in candidate)==('credit_funding' in shared),'ROUTINE_LIVE_CREDIT_REVIEW_SCOPE')
        if 'credit_funding' in shared:
            proof=candidate['credit_funding_review']
            need(isinstance(proof,dict) and set(proof)=={'revision_id','pack_count','stripe_live_prices_verified'} and proof['revision_id']==shared['credit_funding']['topup_revision_id'] and type(proof['pack_count']) is int and 1<=proof['pack_count']<=16 and proof['stripe_live_prices_verified'] is True,'ROUTINE_LIVE_CREDIT_REVIEW_EVIDENCE')
    e=doc['evidence']
    if 'fly_retained_sample' in e:
        need(role=='web','ROUTINE_FLY_PREPARE_SCOPE');fly_adjusted_counts(e['workloads_sample'],e['fly_retained_sample'])
    if role=='web':
        if a.ingress_ref(cfg.get('runtime_policy')):need(type(e.get('ingress_enrolled')) is bool,'ROUTINE_INGRESS_PREPARE_EVIDENCE')
        if a.retained_ingress_ref(cfg.get('runtime_policy')):
            need(e.get('ingress_enrolled') is True and a.INGRESS_NAME in doc['retained'] and a.INGRESS_NAME not in names,'ROUTINE_RETAINED_INGRESS_EVIDENCE')
        need(e['platform_system_id']==m['PLATFORM_SYSTEM_ID'] and e['receiver_source_parity'] is True and e['candidate_worker_release_check']==('passed' if selected else 'not-selected') and set(e['ledger'])=={'applied','pending'} and type(e['ledger']['applied']) is int and e['ledger']['applied']>0 and HEX.fullmatch(e['migration_manifest_sha256']),'ROUTINE_PREPARE_WEB_EVIDENCE')
        if app.combined_peer_schema(cfg):
            import platform_peer_schema_contract as contract
            contract.verify_peer_ledger(e['ledger'],e['migration_manifest_sha256'])
            need(doc['retained'].get('platform_pending_inventory_sha256')==contract.PENDING_SHA,
                 'PLATFORM_PEER_PREPARED_INVENTORY')
        else:
            need(e['ledger']['pending']==cfg.get('migration_plan',{}).get('pending',[]),'ROUTINE_PREPARE_WEB_EVIDENCE')
        if cfg.get('migration_plan'):
            import rehearsal
            need(e['migration_manifest_sha256']==cfg['migration_plan']['candidate_inventory_sha256'],'ROUTINE_MIGRATION_MANIFEST_DRIFT')
            rehearsal.verify_routine_rehearsal(engine,a,m,cfg,doc['retained'],e['migration_rehearsal'])
        reviewed=reviewed_pending(doc)
        need(('pending_publication_evidence' in e)==bool(reviewed),'ROUTINE_PENDING_PUBLICATION_PREPARE_SCOPE')
        if reviewed:
            proof=e['pending_publication_evidence'];need(isinstance(proof,dict) and set(proof)==set(reviewed) and all(isinstance(row,dict) and set(row)=={'operationId','sha256'} and row['operationId']==reviewed[k] and isinstance(row['sha256'],str) and HEX.fullmatch(row['sha256']) for k,row in proof.items()),'ROUTINE_PENDING_PUBLICATION_PREPARE_EVIDENCE')
    else:
        need(e['admission_open'] is True and type(e['rootless_uid']) is int and e['rootless_uid']>0 and e['rootless_uid']==doc['retained']['rootless_uid'] and e['isolated_admission_lifecycle_rehearsal']==('passed' if selected else 'not-selected'),'ROUTINE_PREPARE_INFRA_EVIDENCE')
    need(('retained_publications' not in e or role=='web' and not cfg.get('hosting_plan')) and ('retained_hosting' not in e or role=='infra' and not cfg.get('hosting_plan')),'ROUTINE_RETAINED_PREPARE_SCOPE')
    need(('hosting_plan' in e)==(role=='infra' and bool(cfg.get('hosting_plan'))),'ROUTINE_HOSTING_PREPARE_SCOPE')
    if role=='infra' and cfg.get('hosting_plan'):
        h=e['hosting_plan'];need(h['upgrade_mode']=='admission-only-controller' and h['candidate_policy']['resourceBudget']==cfg['hosting_plan']['resourceBudget'] and sha(canonical(h['admission_snapshot']))==cfg['hosting_plan']['admission_snapshot_sha256'],'ROUTINE_HOSTING_PREPARE_EVIDENCE');routine_hosting_snapshot(doc)
    renewal=a.renewal_handoff_settings(cfg.get('runtime_policy'))
    need('renewal_retained_web' not in e or role=='web' and renewal is not None,'ROUTINE_RENEWAL_RETAINED_WEB_SCOPE')
    need('renewal_retained_infra' not in e or role=='infra' and renewal is not None and e['renewal_retained_infra'] is True,'ROUTINE_RENEWAL_RETAINED_INFRA_SCOPE')
    if renewal:
        if role=='web':
            need(bool(e.get('retained_publications')),'ROUTINE_RENEWAL_OCCUPIED_ONLY')
            if 'renewal_retained_web' in e:
                import renewal_coordinator as rc
                rc.check_retained_web_receipt(e['renewal_retained_web'])
                need(('domain_mode' in e['renewal_retained_web'])==rc.replacement_policy(cfg),'ROUTINE_RENEWAL_PAIRED_RECEIPT_SCOPE')
            if renewal.get('paired_domains') is True or renewal.get('refresh_service') is True:need('renewal_retained_web' in e,'ROUTINE_RENEWAL_PAIRED_RETAINED_REQUIRED')
            if renewal.get('refresh_service') is True:need(e['renewal_retained_web'].get('domain_mode')==rc.refresh_domain_mode(cfg),'ROUTINE_RENEWAL_REFRESH_DOMAIN_MODE')
            if cfg.get('runner'):need(e.get('renewal_retained_web',{}).get('domain_mode')==('canonical' if renewal.get('refresh_service') is True and renewal.get('paired_domains') is not True else 'paired'),'ROUTINE_COMBINED_RENEWAL_NOT_PAIRED')
        else:
            from renewal_coordinator import predecessor_control,retained_gateway_control,retained_gateway_pins
            h=e['retained_hosting'];need(bool(h.get('active')),'ROUTINE_RENEWAL_OCCUPIED_ONLY')
            prior=h['controller']==str(predecessor_control(renewal));recovered=retained_gateway_pins(renewal)
            need(recovered is None or not prior,'ROUTINE_RECOVERED_GATEWAY_RETENTION_ONLY')
            pins=renewal['compatibility']['predecessor'] if prior else (recovered or renewal['compatibility']['candidate'])
            need(h['controllerPins']==pins and (prior or h['controller']==str(retained_gateway_control(renewal)) and e.get('renewal_retained_infra') is True),'ROUTINE_RENEWAL_PREDECESSOR_DRIFT')
            need(prior==('gateway_transition_preflight' in e),'ROUTINE_GATEWAY_PREPARATION_SCOPE')
            if cfg.get('runner'):need(e.get('renewal_retained_infra') is True and not prior,'ROUTINE_COMBINED_RENEWAL_NOT_RETAINED')
            if prior:
                g=e['gateway_transition_preflight'];need(g['schema']==1 and g['kernel_selector']=='verified' and g['production_listener_mutated'] is False and g['process']['controller']==h['controller'],'ROUTINE_GATEWAY_PREPARATION_PROOF')
    redirect=cfg.get('runtime_policy',{}).get('redirect_transition')
    if redirect:
        if role=='web':
            need(e.get('renewal_redirect_acl_preflight')=={'before_sha256':redirect['before_sha256'],'after_sha256':redirect['after_sha256'],'production_mutated':False},'ROUTINE_REDIRECT_ACL_PREPARATION_SCOPE')
        else:
            g=e['redirect_gateway_preflight'];need(g['schema']==1 and g['kernel_selector']=='verified' and g['production_listener_mutated'] is False and g['process']['controller']==e['retained_hosting']['controller'],'ROUTINE_REDIRECT_GATEWAY_PREPARATION_PROOF')
    v154=cfg.get('runtime_policy',{}).get('v154_controller_transition')
    if v154 and role=='infra':
        proof=e['v154_gateway_preflight'];g=proof['gateway']
        manifest=''.join(f'{v}  {k}\n' for k,v in sorted(v154['controller_pins'].items())).encode()
        need(proof['controller']=='/opt/zoebuild-hosting-'+sha(manifest)[:16] and proof['bundle_sha256']==v154['bundle_sha256'] and
             g['schema']==1 and g['kernel_selector']=='verified' and g['production_listener_mutated'] is False and
             g['process']['controller']==e['retained_hosting']['controller'],'ROUTINE_V154_GATEWAY_PREPARATION_PROOF')
    if cfg.get('runtime_policy',{}).get('rpc_transport_transition') and role=='infra':
        g=e['rpc_gateway_preflight'];need(g['schema']==1 and g['kernel_selector']=='verified' and g['production_listener_mutated'] is False and g['process']['controller']==e['retained_hosting']['controller'],'RPC_TRANSPORT_GATEWAY_PREPARATION_PROOF')
    return doc


def routine_live(m,cfg,role,doc):
    import deploy as engine,activation as a,application_update as app,cutover_coordinator as co,checks as c
    if role=='web':a.ingress_retirement_history_guard(engine.BASE/'ingress-retirement')
    key='app' if role=='web' else 'runner';selected=cfg[key] is not None
    names=app.planned_names(a,cfg,role)
    all_names=m['WEB_NAMES' if role=='web' else 'INFRA_NAMES']
    new=copy.deepcopy(m);ref,rev=(cfg[key],cfg['release']) if selected else app.component_reference(c,names,key)
    new['SHA']=rev;new['IMAGES'][key]=ref;app.configure_signer(a,new,cfg,role);c.configure(new);engine.health(role);c.verify_shared_web_maintenance_mount(m,role)
    hashes=c.routine_config_hashes(m,role);compose_names=[n for n in all_names if n in m['SERVICES']]
    app.refresh_services(c,m,new,role,compose_names,hashes);c.configure(new)
    if not (role=='web' and a.shared_web_settings(cfg.get('runtime_policy'))):need(hashes==doc['config_sha256'],'ROUTINE_CONFIG_DRIFT')
    def baseline():
        out={}
        for n in all_names:
            r=c.inspect(c.D,'container',n)
            out[n]={'id':r['Id'],'image_id':r['Image'],'started_at':r['State']['StartedAt'],'restart_count':r['RestartCount'],'restart_policy':r['HostConfig']['RestartPolicy'],'compose':new['SERVICES'].get(n)}
            need(r['State']['Running'] and not r['State'].get('Restarting') and not r['State'].get('Paused') and not r['State'].get('OOMKilled'),'ROUTINE_SERVICE_NOT_READY:'+n)
        return out
    need(baseline()==doc['baseline'],'ROUTINE_BASELINE_DRIFT')
    with tempfile.TemporaryDirectory(prefix='zb-routine-review-',dir=engine.BASE) as tmp:
        work=P(tmp).resolve();plans=[app.plan_service(a,c,new,cfg,role,n,work,selected) for n in names]
        need(plans==doc['services'],'ROUTINE_SERVICE_PLAN_DRIFT')
        if role=='web' and a.shared_web_settings(cfg.get('runtime_policy')):
            need(app.shared_web_plan(c,a,new,cfg,work,hashes)==doc['retained']['shared_web_candidate'] and hashes==doc['config_sha256'],'ROUTINE_SHARED_WEB_PLAN_DRIFT')
        configs={n:c.checked_config(n) for n in compose_names}
        if role=='web':
            if a.INGRESS_NAME in configs:
                a.verify_retained_ingress(c,cfg.get('runtime_policy'),configs[a.INGRESS_NAME][0])
                observed=app.ingress_evidence(a,c,configs,doc['baseline'])['ingress_enrolled']
                need(observed==doc['evidence'].get('ingress_enrolled',False),'ROUTINE_INGRESS_ENROLLMENT_DRIFT')
            if cfg.get('migration_plan') or cfg.get('post_schema_plan') or app.combined_peer_schema(cfg):
                contract=app.schema_contract(c,a,cfg,ref,plans);need(all(doc['retained'][k]==v for k,v in contract.items()),'ROUTINE_SCHEMA_DRIFT')
                if cfg.get('migration_plan'):
                    roles=app.runtime_database_roles(configs,plans)
                    need(roles==doc['evidence']['runtime_database_roles'],'ROUTINE_RUNTIME_DB_ROLE_DRIFT');co.routine_migration_authority(new,cfg['migration_plan'],roles)
                evidence=app.prepare_web(c,a,co,new,False,configs,plans,cfg)
            else:
                h=doc['retained']['prisma_schema_and_migrations_sha256']
                need(HEX.fullmatch(h) and all(app.schema_hash(c,r)==h for r in {ref,*(x['rollback_image'] for x in plans if x.get('name')!=a.INGRESS_NAME)}),'ROUTINE_SCHEMA_DRIFT')
                evidence=app.prepare_web(c,a,co,new,False,configs,plans,cfg) if reviewed_pending(doc) or 'retained_publications' in doc['evidence'] or fly_policy(doc) else app.prepare_web(c,a,co,new,False,configs,plans)
            if reviewed_pending(doc):need(evidence['pending_publication_evidence']==doc['evidence']['pending_publication_evidence'],'ROUTINE_PENDING_PUBLICATION_JOURNAL_DRIFT')
            if 'retained_publications' in doc['evidence']:
                need(evidence['retained_publications']==doc['evidence']['retained_publications'],'ROUTINE_RETAINED_PUBLICATION_DRIFT')
                if a.renewal_handoff_settings(cfg.get('runtime_policy')):
                    import renewal_coordinator as rc
                    prior=rc.retained_web_preparation(new,cfg,doc,retained_active(evidence['retained_publications']))
                    need(all(prior.get(k)==doc['evidence'].get(k) for k in ('renewal_retained_web','renewal_redirect_acl_preflight')),'ROUTINE_RENEWAL_RETAINED_WEB_DRIFT')
            need(all(evidence[k]==doc['evidence'][k] for k in ('platform_system_id','migration_manifest_sha256','ledger','receiver_source_parity')),'ROUTINE_LEDGER_DRIFT')
            result={'idle':evidence['idle_sample'],'workloads':evidence['workloads_sample'],'ledger':evidence['ledger']}
            if fly_policy(doc):result['fly_retained']=evidence['fly_retained_sample']
            elif evidence.get('fly_retained_sample'):result['idle']=False # old receipt has no preservation contract
        else:
            evidence=app.prepare_infra(c,a,co,new,False,plans,work)
            need(evidence['rootless_uid']==doc['evidence']['rootless_uid'] and evidence['admission_open'] is True,'ROUTINE_EXECUTOR_DRIFT')
            if cfg.get('hosting_plan'):
                import hosting_upgrade as hosting
                need(hosting.prepare_admitted_plan(c,m,app.HERE/'hosting.tar.gz',cfg['hosting_plan'])==doc['evidence']['hosting_plan'],'ROUTINE_HOSTING_PLAN_DRIFT')
            result={'idle':evidence['runner_idle_sample'] and evidence['executor_container_count_sample']==0,'executor_container_count':evidence['executor_container_count_sample'],'admission_open':True,'maintenance_ready':routine_preview_readiness(c,co,a,app,new,doc)}
            if 'retained_hosting' in doc['evidence']:
                if doc['evidence'].get('renewal_retained_infra') is True:routine_retained_hosting(c,co,new,doc)
                result['retained_active']=doc['evidence']['retained_hosting']['active']
                if a.renewal_handoff_settings(cfg.get('runtime_policy')):
                    import renewal_coordinator as rc
                    evidence=rc.infra_preparation(c,new,cfg)
                    need(all(evidence.get(k)==doc['evidence'].get(k) for k in ('retained_hosting','renewal_retained_infra','gateway_transition_preflight','redirect_gateway_preflight','rpc_gateway_preflight','v154_gateway_preflight')),'ROUTINE_GATEWAY_PREPARATION_DRIFT')
                    result['renewal_mode']='retained' if doc['evidence'].get('renewal_retained_infra') else 'initial'
        need(baseline()==doc['baseline'] and all(c.file_digest(P(p))==h for p,h in hashes.items()),'ROUTINE_BASELINE_CHANGED_DURING_REVIEW')
        c.verify_routine_stage_admission(role,doc)
    return result


def routine_hosted_binding_value(cfg,pins,value):
    import hosting_upgrade as hosting
    need(isinstance(value,dict) and set(value)=={'schema','request','result'} and value['schema']==1,'ROUTINE_HOSTED_BINDING_SCHEMA')
    request=value['request'];result=value['result']
    hosting.validate_static_stage_request(cfg,request)
    need(request['prepared']==pins and isinstance(result,dict) and set(result)=={'receipt_sha256','plan_sha256','tool_sha256'} and all(isinstance(x,str) and HEX.fullmatch(x) for x in result.values()),'ROUTINE_HOSTED_BINDING_PINS')
    return value


def routine_hosted_binding(cfg,pins):
    # The package digest is part of the cross-host run scope. A missing or
    # swapped attachment cannot turn a combined approval into app-only approval.
    path=P(__file__).resolve().parent/'hosted-stage-binding.json'
    if not os.path.lexists(path):
        need(not cfg.get('post_schema_plan') and not cfg.get('runtime_policy',{}).get('coordinated_release'),'ROUTINE_REDIRECT_HOSTED_BINDING_REQUIRED');return None
    safe(path);return routine_hosted_binding_value(cfg,pins,json.loads(path.read_bytes()))


def routine_schema_binding_value(cfg,pins,value):
    import application_update as app
    import activation as a
    plan=app.reviewed_routine_schema_plan(cfg['migration_plan'],cfg['release'])
    policy=a.runtime_policy(cfg['runtime_policy']);renewal=policy.get('hosted_renewal',{})
    need(cfg['app'] is not None and cfg['runner'] is None and not cfg.get('hosting_plan') and policy.get('custom_domains') is True and renewal.get('paired_domains') is True and
         not renewal.get('refresh_service') and not renewal.get('billing_acl_upgrade') and not any(k in policy for k in ('shared_web','ingress_signer_image','preview_budget','cloudflare_pages_runner','ingress_maintenance_progress')),'ROUTINE_SCHEMA_RETAINED_SCOPE')
    expected={'schema':1,'release':cfg['release'],'prepared':pins,'migration_sha256':sha(canonical(plan)),'phase':'schema-only'}
    need(value==expected,'ROUTINE_SCHEMA_BINDING_SCOPE')
    return value


def routine_schema_binding(cfg,pins):
    path=P(__file__).resolve().parent/'schema-preparation-binding.json'
    if not os.path.lexists(path):return None
    need(not routine_hosted_binding(cfg,pins),'ROUTINE_SCHEMA_HOSTED_EXCLUSIVE')
    safe(path);return routine_schema_binding_value(cfg,pins,json.loads(path.read_bytes()))


def routine_schema_prepared(cfg,pins,doc):
    value=routine_schema_binding(cfg,pins)
    if value:
        evidence=doc['evidence']
        if doc['role']=='web':
            need(doc['component_selected'] is True and evidence.get('ingress_enrolled') is True and evidence.get('renewal_retained_web') and evidence.get('retained_publications'),'ROUTINE_SCHEMA_WEB_RETAINED_SCOPE')
        else:
            need(doc['component_selected'] is False and evidence.get('renewal_retained_infra') is True and 'gateway_transition_preflight' not in evidence,'ROUTINE_SCHEMA_INFRA_RETAINED_SCOPE')
    return value


def routine_hosted_plan(c,m,cfg,pins,doc,binding,*,live=False):
    import hosting_upgrade as hosting,renewal_coordinator as renewal
    evidence=doc['evidence'];expected=evidence['retained_hosting']
    need(doc['role']=='infra' and evidence.get('renewal_retained_infra') is True and 'gateway_transition_preflight' not in evidence,'ROUTINE_HOSTED_RETAINED_SCOPE')
    routine_hosted_binding_value(cfg,pins,binding)
    plan=hosting.read_static_stage_receipt(BASE,cfg,binding['request'],binding['result'],expected)
    if live:
        def guard():need(renewal.existing_infra(c,m,cfg,expected)==expected,'ROUTINE_HOSTED_BASELINE_DRIFT')
        guard()
        fresh=hosting.static_rollout_worker(c,m,{'mode':'plan','image':binding['request']['image'],'revision':cfg['release']},guard,lambda *_:need(False,'ROUTINE_HOSTED_BIND_MUTATION'))
        need(fresh==plan,'ROUTINE_HOSTED_BIND_PLAN_DRIFT');guard()
    return plan


def routine_bind_host(role,m,cfg,tool,pins,raw):
    import socket,tempfile,zipfile,io
    import deploy as engine,activation as a,application_update as app,coordinator_peer as peer
    need(os.geteuid()==0 and role in ('web','infra') and socket.gethostname()==m['HOSTS'][role][1] and sha(raw)==tool,'ROUTINE_HOST_IDENTITY')
    s=routine_scope(m,cfg,pins,tool);a.safe_root(engine.BASE,True);fd=engine.lock(engine.BASE/'deployment.lock')
    try:
        doc=routine_prepared(m,cfg,pins,role);live=routine_live(m,cfg,role,doc)
        binding=routine_hosted_binding(cfg,pins)
        schema_binding=routine_schema_prepared(cfg,pins,doc)
        if binding or schema_binding:routine_assert_no_other(engine,engine.BASE/'runs'/s['run_id'])
        if binding and role=='infra':
            import checks as c
            routine_hosted_plan(c,m,cfg,pins,doc,binding,live=True)
        value={'schema':1,'scope':s,'manifest':m,'release':cfg,'prepared':pins,'tool_sha256':tool,'role':role,'mutation_authorized':False}
        root=engine.BASE/'runs'
        a.safe_root(root,True);d=root/s['run_id']
        if not d.exists():
            with tempfile.TemporaryDirectory(prefix='.routine-bind-',dir=root) as tmp:
                target=P(tmp)/'run';target.mkdir(mode=0o700);code=target/('routine-code-'+tool);code.mkdir(mode=0o700)
                with zipfile.ZipFile(io.BytesIO(raw)) as z:
                    renewal=a.renewal_handoff_settings(cfg.get('runtime_policy'))
                    names=set(app.PREPARE_MODULES)|({'hosting.tar.gz'} if cfg.get('hosting_plan') or renewal else set())|({'renewal-compose.yml'} if renewal else set())
                    if cfg.get('runtime_policy',{}).get('redirect_transition'):
                        names.add('redirect-hosting.tar.gz');need(sha(z.read('redirect-hosting.tar.gz'))==cfg['runtime_policy']['redirect_transition']['bundle_sha256'],'ROUTINE_REDIRECT_BUNDLE_DRIFT')
                    if cfg.get('runtime_policy',{}).get('v154_controller_transition'):
                        names.add('v154-hosting.tar.gz');need(sha(z.read('v154-hosting.tar.gz'))==cfg['runtime_policy']['v154_controller_transition']['bundle_sha256'],'ROUTINE_V154_BUNDLE_DRIFT')
                    if binding:names.add('hosted-stage-binding.json');need(z.read('hosted-stage-binding.json')==canonical(binding),'ROUTINE_HOSTED_BINDING_DRIFT')
                    if schema_binding:names.add('schema-preparation-binding.json');need(z.read('schema-preparation-binding.json')==canonical(schema_binding),'ROUTINE_SCHEMA_BINDING_DRIFT')
                    need(len(z.namelist())==len(names) and set(z.namelist())==names,'ROUTINE_PACKAGE_INVENTORY')
                    if cfg.get('hosting_plan') or renewal:need(sha(z.read('hosting.tar.gz'))==(cfg.get('hosting_plan') or renewal)['bundle_sha256'],'ROUTINE_HOSTING_BUNDLE_DRIFT')
                    if renewal:need(sha(z.read('renewal-compose.yml'))==renewal['compose_sha256'],'ROUTINE_RENEWAL_PROFILE_DRIFT')
                    for n in sorted(names):peer.install_exact(code/n,z.read(n))
                peer.install_exact(code/'package.zip',raw);peer.install_exact(target/'routine.json',canonical(value)+b'\n');peer.sync_dir(code);peer.sync_dir(target)
                os.rename(target,d);peer.sync_dir(root)
        a.safe_root(d,True);a.safe_root(d/'routine.json');need(engine.read(d/'routine.json')==value,'ROUTINE_BINDING_DRIFT')
        routine_verify_package(d/('routine-code-'+tool),tool)
        print('ROUTINE_BIND_LIVE='+json.dumps(live,sort_keys=True),flush=True)
        print('ROUTINE_BIND_ROLE=PASS '+role,flush=True);print('ROUTINE_ID='+s['run_id'],flush=True)
    finally:os.close(fd)


def routine_verify_package(code,tool):
    safe(code,True);safe(code/'package.zip');raw=(code/'package.zip').read_bytes();need(sha(raw)==tool and len(raw)<=2097152,'ROUTINE_PACKAGE_DIGEST')
    # Inventory is independently fixed at bootstrap; verify the entire stored
    # package before importing any of its modules at the restricted endpoint.
    names={'application_update.py','deploy.py','checks.py','catalog.py','activation.py','runner_admission.py','cutover_coordinator.py','coordinator_peer.py','cutover_operations.py','hosting_upgrade.py','hosting_static_rollout.py','migration_authority.py','rehearsal.py','pre_migration_recovery.py','application_update_activation.py','renewal_enrollment.py','renewal_control_transition.py','renewal_owner_transition.py','renewal_web_proof.py','renewal_coordinator.py','renewal_gateway_transition.py','release_retained_policy.py'}
    with zipfile.ZipFile(io.BytesIO(raw)) as z:
        if 'platform_contract.py' in z.namelist():names.add('platform_contract.py')
        if 'platform_peer_schema_contract.py' in z.namelist():
            need('platform_contract.py' in names,'ROUTINE_PLATFORM_CONTRACT_INVENTORY');names.add('platform_peer_schema_contract.py')
        if 'hosting.tar.gz' in z.namelist():names.add('hosting.tar.gz')
        if 'redirect-hosting.tar.gz' in z.namelist():names.add('redirect-hosting.tar.gz')
        if 'v154-hosting.tar.gz' in z.namelist():names.add('v154-hosting.tar.gz')
        if 'renewal-compose.yml' in z.namelist():names.add('renewal-compose.yml')
        if 'hosted-stage-binding.json' in z.namelist():names.add('hosted-stage-binding.json')
        if 'schema-preparation-binding.json' in z.namelist():names.add('schema-preparation-binding.json')
        need(len(z.namelist())==len(names) and set(z.namelist())==names and set(p.name for p in code.iterdir())==names|{'package.zip'},'ROUTINE_PACKAGE_INVENTORY')
        for n in names:safe(code/n);need((code/n).read_bytes()==z.read(n),'ROUTINE_PACKAGE_MODULE_DRIFT:'+n)


def routine_context(read_prepared=True):
    import socket
    need(os.geteuid()==0,'ROUTINE_ROOT_REQUIRED');os.umask(0o077)
    code=P(__file__).resolve().parent;d=code.parent;need(d.parent==BASE/'runs' and HEX.fullmatch(d.name) and re.fullmatch(r'routine-code-[a-f0-9]{64}',code.name),'ROUTINE_CODE_PATH')
    for p in (BASE,BASE/'runs',d):safe(p,True)
    tool=code.name[len('routine-code-'):];routine_verify_package(code,tool)
    sys.path.insert(0,str(code));import deploy as engine,activation as a
    safe(d/'routine.json');value=engine.read(d/'routine.json')
    need(set(value)=={'schema','scope','manifest','release','prepared','tool_sha256','role','mutation_authorized'} and value['schema']==1 and value['mutation_authorized'] is False and value['tool_sha256']==tool,'ROUTINE_CONTEXT_SCHEMA')
    m,cfg,pins,role=value['manifest'],value['release'],value['prepared'],value['role'];s=routine_scope(m,cfg,pins,tool)
    renewal=a.renewal_handoff_settings(cfg.get('runtime_policy'));bundle=code/'hosting.tar.gz';need(bundle.exists()==bool(cfg.get('hosting_plan') or renewal),'ROUTINE_HOSTING_BUNDLE_SCOPE')
    if cfg.get('hosting_plan') or renewal:need(sha(bundle.read_bytes())==(cfg.get('hosting_plan') or renewal)['bundle_sha256'],'ROUTINE_HOSTING_BUNDLE_DRIFT')
    redirect=cfg.get('runtime_policy',{}).get('redirect_transition');redirect_bundle=code/'redirect-hosting.tar.gz';need(redirect_bundle.exists()==bool(redirect),'ROUTINE_REDIRECT_BUNDLE_SCOPE')
    if redirect:need(sha(redirect_bundle.read_bytes())==redirect['bundle_sha256'],'ROUTINE_REDIRECT_BUNDLE_DRIFT')
    v154=cfg.get('runtime_policy',{}).get('v154_controller_transition');v154_bundle=code/'v154-hosting.tar.gz';need(v154_bundle.exists()==bool(v154),'ROUTINE_V154_BUNDLE_SCOPE')
    if v154:need(sha(v154_bundle.read_bytes())==v154['bundle_sha256'],'ROUTINE_V154_BUNDLE_DRIFT')
    profile=code/'renewal-compose.yml';need(profile.exists()==bool(renewal),'ROUTINE_RENEWAL_PROFILE_SCOPE')
    if renewal:need(sha(profile.read_bytes())==renewal['compose_sha256'],'ROUTINE_RENEWAL_PROFILE_DRIFT')
    need(s==value['scope'] and d.name==s['run_id'] and role in ('web','infra') and socket.gethostname()==m['HOSTS'][role][1],'ROUTINE_CONTEXT_IDENTITY')
    routine_hosted_binding(cfg,pins)
    doc=routine_prepared(m,cfg,pins,role) if read_prepared else None
    if doc is not None:routine_schema_prepared(cfg,pins,doc)
    else:routine_schema_binding(cfg,pins)
    return d,m,cfg,pins,role,s,doc


def routine_peer_entry(mode,extra=''):
    d,m,cfg,pins,role,s,doc=routine_context(mode!='revoke')
    import deploy as engine,coordinator_peer as peer
    def directory_fn(scope,expected,create=True):
        need(scope==s and expected==role,'ROUTINE_PEER_ROLE')
        p=d/'coordinator-peer'
        if not os.path.lexists(p):
            need(create,'ROUTINE_PEER_NOT_ENROLLED');p.mkdir(mode=0o700);peer.sync_dir(d)
        peer.check_path(p,True);need(stat.S_IMODE(p.stat().st_mode)==0o700,'ROUTINE_PEER_MODE');return p,m
    def response(nonce,live):
        return {'protocol':'zoebuild-routine-peer-v1','scope':s,'host':m['HOSTS']['infra'][1],'release':cfg,'stage_pins':doc['stage_pins'],'prepare_tool_sha256':doc['tool_sha256'],'nonce':nonce,'readiness':live,'mutation_authorized':False}
    def validate_response(value,scope,manifest,nonce):
        need(scope==s and manifest==m and isinstance(value,dict),'ROUTINE_PEER_RESPONSE_SCOPE')
        live=value.get('readiness');expected={'idle','executor_container_count','admission_open','maintenance_ready'}|({'retained_active'} if 'retained_publications' in doc['evidence'] else set())
        if cfg.get('runtime_policy',{}).get('hosted_renewal'):expected.add('renewal_mode')
        need(isinstance(live,dict) and set(live)==expected and type(live['maintenance_ready']) is bool and type(live['idle']) is bool and type(live['executor_container_count']) is int and live['executor_container_count']>=0 and live['admission_open'] is True,'ROUTINE_PEER_READINESS')
        if 'renewal_mode' in expected:need(live['renewal_mode']==('retained' if doc['evidence'].get('renewal_retained_web') else 'initial'),'ROUTINE_RENEWAL_CROSS_HOST_MODE')
        if 'retained_publications' in doc['evidence']:require_retained_peer(doc['evidence']['retained_publications'],live['retained_active'])
        need(value==response(nonce,live),'ROUTINE_PEER_RESPONSE_IDENTITY')
        print('ROUTINE_INFRA_READINESS='+json.dumps(live,sort_keys=True),flush=True)
    q=None
    if mode=='endpoint' and role=='infra' and not extra:
        raw=sys.stdin.buffer.readline(8193);need(len(raw)<=8192,'ROUTINE_PEER_REQUEST_SIZE');q=json.loads(raw)
        if isinstance(q,dict) and q.get('operation') in ('renewal-handoff','renewal-preflight'):
            return routine_renewal_endpoint(d,m,cfg,pins,role,s,doc,q,preflight=q['operation']=='renewal-preflight')
        if isinstance(q,dict) and q.get('operation')=='routine-database-runtime':
            return routine_database_runtime_endpoint(d,m,cfg,pins,role,s,doc,q)
        need(not sys.stdin.buffer.read(1),'ROUTINE_PEER_TRAILING_FRAME')
        if isinstance(q,dict) and q.get('operation') in ('routine-recovery-fence','routine-recovery-release'):
            import checks as c,contextlib
            gate=c.host_housekeeper();fd=gate.engine.acquire_deployment_lock(engine.BASE)
            try:
                with contextlib.redirect_stdout(sys.stderr):result=routine_recovery_fence_endpoint(d,m,cfg,pins,role,s,doc,q,gate)
                print(json.dumps(result,sort_keys=True),flush=True);return
            finally:os.close(fd)
        if isinstance(q,dict) and q.get('operation')=='routine-status':
            import contextlib
            with contextlib.redirect_stdout(sys.stderr):result=routine_transaction_endpoint(d,m,cfg,pins,role,s,doc,q)
            print(json.dumps(result,sort_keys=True),flush=True);return
    fd=engine.lock(engine.BASE/'deployment.lock')
    try:
        if mode=='web-key' and role=='web':peer.web_key(s,extra,directory_fn)
        elif mode=='infra-install' and role=='infra':
            path=P(__file__).resolve();source=("import hashlib,os,pathlib,sys\nassert os.geteuid()==0 and sys.argv[1:]==['endpoint']\n"+f"p=pathlib.Path({str(path)!r})\nassert hashlib.sha256(p.read_bytes()).hexdigest()=={sha(path.read_bytes())!r}\nos.execv('/usr/bin/python3',['/usr/bin/python3','-I','-B',str(p),'endpoint'])\n").encode()
            peer.install_infra(s,extra,source,directory_fn)
        elif mode=='verify' and role=='web' and not extra:
            live=routine_live(m,cfg,role,doc);print('ROUTINE_WEB_READINESS='+json.dumps(live,sort_keys=True),flush=True)
            import checks as c,cutover_coordinator as co
            routine_verify_worker_shutdown(c,co,doc)
            peer.check_transport(s,directory_fn,peer.request,validate_response,timeout=180,max_response_bytes=1048576)
            routine_paired_preflight(d,m,cfg,pins,role,s,doc)
            print('ROUTINE_CROSS_HOST_BINDING=PASS',flush=True)
        elif mode=='endpoint' and role=='infra' and not extra:
            import contextlib
            if isinstance(q,dict) and q.get('operation')=='routine-submit':
                with contextlib.redirect_stdout(sys.stderr):result=routine_transaction_endpoint(d,m,cfg,pins,role,s,doc,q)
            else:
                nonce=peer.validate_request(q,s)
                with contextlib.redirect_stdout(sys.stderr):live=routine_live(m,cfg,role,doc)
                result=response(nonce,live)
            print(json.dumps(result,sort_keys=True),flush=True)
        elif mode=='revoke' and role=='infra' and not extra:
            need(routine_state(d,s,role)['status'] in ('new','opened','rolled-back','drain-aborted'),'ROUTINE_REVOKE_ACTIVE_OR_BLOCKED');peer.revoke_infra(s,directory_fn)
        else:raise RuntimeError('ROUTINE_PEER_MODE')
    finally:os.close(fd)


def routine_peer_local(engine,m,cfg,pins,tool,action):
    import coordinator_peer as peer
    s=routine_scope(m,cfg,pins,tool);rid=s['run_id'];code=BASE/'runs'/rid/('routine-code-'+tool)/'application_update_activation.py'
    def command(mode,extra=None):
        return 'sudo /usr/bin/python3 -I -B '+shlex.quote(str(code))+' '+shlex.quote(mode)+(' '+shlex.quote(extra) if extra is not None else '')
    print('ROUTINE_ID='+rid,flush=True);print('ROUTINE_COORDINATOR_SHA256='+tool,flush=True)
    if action=='bind':
        hk=peer.public_key(engine.ssh(m,'infra','cat /etc/ssh/ssh_host_ed25519_key.pub',False))
        key=peer.capture_public_key(m,command('web-key',hk));engine.ssh(m,'infra',command('infra-install',key))
    if action=='revoke':engine.ssh(m,'infra',command('revoke'))
    elif action in ('bind','status'):engine.ssh(m,'web',command('verify'))
    elif action=='activate':
        engine.ssh(m,'infra',command('transaction-approve'));engine.ssh(m,'web',command('transaction-approve'));engine.ssh(m,'web',command('transaction-submit'));return
    elif action=='transaction-status':
        for role in ('infra','web'):engine.ssh(m,role,command('transaction-status'))
        return
    elif action=='rollback':engine.ssh(m,'web',command('transaction-rollback'));return
    elif action=='resume-database':engine.ssh(m,'web',command('transaction-resume-database'));return
    else:raise RuntimeError('ROUTINE_PEER_ACTION')
    print('ACTIVATION_AUTHORIZED=NO',flush=True)


# The routine transaction allows immutable image updates and the narrowly scoped
# private media mount, with an identical, fully applied migration ledger. It shares the existing coordinator
# operations; a phase with an uncertain outcome is never blindly dispatched again.
ROUTINE_PHASES={'fence':('new','fenced'),'replace':('fenced','ready'),'open':('ready','opened')}
ROUTINE_ACTIVE={'submitted','running'}


def routine_modules():
    import deploy as engine,checks as c,cutover_coordinator as co,runner_admission as admission,activation as a,application_update as app
    return engine,c,co,admission,a,app


def routine_current(d,m,cfg,pins,role,s,doc):
    # Only root-owned immutable receipts are accepted by routine_context.
    engine,c,co,admission,a,app=routine_modules()
    new=copy.deepcopy(m);new['CONFIGS'][role]=doc['config_sha256']
    key='app' if role=='web' else 'runner'
    if cfg[key]:new['IMAGES'][key]=cfg[key];new['SHA']=cfg['release']
    else:
        new['IMAGES'][key],new['SHA']=app.component_reference(c,[x['name'] for x in doc['services']],key)
    app.configure_signer(a,new,cfg,role)
    for name,entry in doc['baseline'].items():
        if entry['compose'] is not None:new['SERVICES'][name]=copy.deepcopy(entry['compose'])
    c.configure(new);return new


def routine_state(d,s,role):
    import deploy as engine
    p=d/'routine-journal.json'
    if not p.exists():return {'schema':1,'scope':s,'role':role,'status':'new','events':[]}
    safe(p);v=engine.read(p);need(v['schema']==1 and v['scope']==s and v['role']==role and isinstance(v['events'],list),'ROUTINE_JOURNAL_SCOPE');return v


def public_maintenance_status(v,now):
    events=v['events'];names={e['event'] for e in events};status=v['status']
    if status=='passed' and 'technical-health-passed' in names:phase='completed'
    elif status=='rolled-back' and 'rollback-health-passed' in names:phase='restored'
    elif status=='aborted-before-maintenance':phase='cancelled'
    elif status not in ('submitted','running'):phase='attention'
    elif v.get('phase') in ('rollback','database-resume'):phase='recovering'
    elif any(e['event']=='infra-phase-verified' and e['details'].get('phase')=='open' for e in events):phase='verifying'
    elif any(e['event']=='infra-phase-verified' and e['details'].get('phase')=='fence' for e in events):phase='updating'
    elif 'maintenance-started' in names:phase='draining'
    else:phase='preparing'
    result={'schema':1,'updateId':sha(('public-maintenance-v1:'+v['scope']['run_id']).encode())[:16],'phase':phase,'updatedAt':now}
    # Milestone weights are presentation only, never time estimates or admission evidence.
    # Only durable completed events contribute; terminal recovery is not a successful update.
    if phase=='completed':result['progress']=100
    elif phase in ('preparing','draining','updating','verifying'):
        milestones={'maintenance-started':5,'ingress-drained':15,'renewal-retained-before-worker-stop':35,
                    'checkpoint-before':40,'fresh-backup-verified':45,'checkpoint-preserved':70,
                    'ingress-open-verified':95,'technical-health-passed':95}
        infra_weights={'fence':25,'replace':65,'open':80}
        result['progress']=max([0]+[milestones.get(e['event'],0) for e in events]+[
            infra_weights.get(e.get('details',{}).get('phase'),0) for e in events if e['event']=='infra-phase-verified'])
    return result


def create_public_maintenance_directory(directory):
    # The detached controller has umask 077. Set the exact public mode only
    # on a newly created directory; never repair an existing untrusted path.
    try:directory.mkdir(mode=0o755)
    except FileExistsError:return
    fd=os.open(directory,os.O_DIRECTORY|os.O_NOFOLLOW)
    try:os.fchmod(fd,0o755)
    finally:os.close(fd)


def publish_public_maintenance(d,v,now):
    # A separate root-owned directory, never mount the private run journal.
    if v['role']!='web' or d!=BASE/'runs'/v['scope']['run_id']:return
    directory=BASE/'public-maintenance';create_public_maintenance_directory(directory)
    st=directory.lstat();need(stat.S_ISDIR(st.st_mode) and st.st_uid==0 and stat.S_IMODE(st.st_mode)==0o755 and directory.resolve()==directory,'PUBLIC_MAINTENANCE_DIRECTORY')
    fd,tmp=tempfile.mkstemp(prefix='.status-',dir=directory)
    try:
        with os.fdopen(fd,'wb') as f:
            os.fchmod(f.fileno(),0o644);f.write(canonical(public_maintenance_status(v,now))+b'\n');f.flush();os.fsync(f.fileno())
        os.replace(tmp,directory/'status.json')
        fd=os.open(directory,os.O_DIRECTORY)
        try:os.fsync(fd)
        finally:os.close(fd)
    finally:
        if os.path.exists(tmp):os.unlink(tmp)


def public_maintenance_selftest():
    v={'scope':{'run_id':'a'*64},'status':'submitted','role':'web','events':[]}
    def phase(expected,progress=None):
        p=public_maintenance_status(v,'fixture');assert p['phase']==expected and len(p['updateId'])==16
        assert set(p)=={'schema','updateId','phase','updatedAt'}|({'progress'} if progress is not None else set())
        assert p.get('progress')==progress
    def event(name,**details):v['events'].append({'event':name,'details':details})
    phase('preparing',0);v['status']='running';event('maintenance-started',secret='not-public');phase('draining',5)
    event('ingress-close-intent');phase('draining',5);event('ingress-drained');phase('draining',15)
    event('infra-phase-submit',phase='fence');phase('draining',15);event('infra-phase-verified',phase='fence');phase('updating',25)
    event('renewal-retained-before-worker-stop');phase('updating',35);event('checkpoint-before');phase('updating',40)
    event('fresh-backup-intent');phase('updating',40);event('fresh-backup-verified');phase('updating',45)
    event('infra-phase-submit',phase='replace');phase('updating',45);event('infra-phase-verified',phase='replace');phase('updating',65)
    event('checkpoint-preserved');phase('updating',70);event('infra-phase-verified',phase='open');phase('verifying',80)
    event('ingress-open-verified');phase('verifying',95);event('technical-health-passed');phase('verifying',95)
    v['status']='passed';phase('completed',100)
    v['status']='blocked';phase('attention');v['status']='running';v['phase']='rollback';phase('recovering')
    v['status']='rolled-back';phase('attention');event('rollback-health-passed');phase('restored')
    v['status']='aborted-before-maintenance';phase('cancelled')
    # Missing ingress/renewal events in other scopes may skip milestones but cannot invent them.
    v['status']='running';v.pop('phase');v['events']=[];event('maintenance-started');event('checkpoint-before');phase('draining',40)
    event('infra-phase-verified',phase='fence');phase('updating',40)
    v['status']='passed';phase('attention')
    with tempfile.TemporaryDirectory() as tmp:
        directory=P(tmp)/'public';old_umask=os.umask(0o077)
        try:
            create_public_maintenance_directory(directory)
            assert stat.S_IMODE(directory.stat().st_mode)==0o755
            directory.chmod(0o700);create_public_maintenance_directory(directory)
            assert stat.S_IMODE(directory.stat().st_mode)==0o700
        finally:os.umask(old_umask)
    print('PUBLIC_MAINTENANCE_PROJECTION_SELF_TEST=PASS (real journal phases, terminal proof and redacted schema)')


def routine_save(d,v,**kw):
    import deploy as engine
    v.update(**kw);engine.atomic(d/'routine-journal.json',v)
    try:publish_public_maintenance(d,v,engine.now())
    except Exception:print('PUBLIC_MAINTENANCE_STATUS_UNAVAILABLE',flush=True)


def routine_record(d,v):
    import deploy as engine
    def record(name,details=None):
        v['events'].append({'time':engine.now(),'event':name,'details':details or {}});routine_save(d,v);print('ROUTINE_EVENT='+name,flush=True)
    return record


def routine_approval(s,cfg=None):
    policy=(cfg or {}).get('runtime_policy',{})
    retained=policy.get('retain_published_runtimes') is True
    import activation
    v154=activation.v154_database_activation_scope(cfg)
    schema_only=bool((cfg or {}).get('migration_plan'))
    need(not policy.get('database_rollout') or retained or schema_only or v154,'ROUTINE_DATABASE_ACTIVATION_RECOVERY_REQUIRED')
    need(not policy.get('retain_shared_web') or v154,'MULTI_RUN_ACTIVATION_INTEGRATION_REQUIRED')
    if retained:
        import activation
        activation.runtime_policy(policy)
        # A pure-additive migration already applied is carried as post_schema;
        # a pending migration_plan would apply during replacement and must not
        # combine with retained published runtimes.
        need(not (cfg or {}).get('migration_plan') and not (cfg or {}).get('hosting_plan'),'RETAIN_PUBLISHED_RUNTIMES_SCOPE')
    return {'schema':1,'scope':s,'maintenance_authorized':True,'migration_authorized':bool((cfg or {}).get('migration_plan')),'automatic_rollback':False,**({'retain_published_runtimes':True} if retained else {})}


def routine_require_approval(d,s,cfg=None):
    import deploy as engine
    p=d/'routine-approval.json';need(p.is_file(),'ROUTINE_MAINTENANCE_AUTHORITY');safe(p);need(engine.read(p)==routine_approval(s,cfg),'ROUTINE_MAINTENANCE_AUTHORITY')


def routine_unit(s,role,phase):return 'zoebuild-routine-'+role+'-'+phase+'-'+s['run_id'][:32]


def routine_assert_no_other(engine,d):
    # Refuse overlapping routine updates, including an interrupted one. The
    # shared deployment lock still protects each actual mutating operation.
    for p in (engine.BASE/'runs').glob('*/routine-journal.json'):
        if p.parent==d:continue
        import release_retained_policy as retained
        safe(p);journal=engine.read(p)
        need(journal['status'] in retained.TERMINAL or retained.reconciled(engine.BASE,p.parent,journal) is not None,'ROUTINE_OTHER_UPDATE_REQUIRES_REVIEW')


def routine_submit(d,s,role,phase,v):
    engine,c,co,*_=routine_modules();name=routine_unit(s,role,phase)
    need(not co.unit_active(name),'ROUTINE_UNIT_ACTIVE')
    routine_save(d,v,status='submitted',prior=v['status'],phase=phase)
    argv=['systemd-run','--no-block','--collect','--unit='+name,'--property=Type=exec','--property=UMask=0077','--property=RuntimeMaxSec=3600','/usr/bin/python3','-I','-B',str(P(__file__).resolve()),'transaction-run',phase]
    try:co.command(argv,20)
    except BaseException:routine_save(d,v,status='blocked',error='SUBMISSION_OUTCOME_REVIEW');raise
    return name


def routine_plan_files(c,co,doc):co.ops.verify_files(c,doc)


def routine_row(c,co,doc,name,mode='old',state=None):
    base=doc['baseline'][name];r=c.inspect(c.D,'container',name)
    if mode=='old':need(r['Id']==base['id'] and r['Image']==base['image_id'],'ROUTINE_ORIGINAL_IDENTITY:'+name)
    else:
        svc=co.service(doc,name);expected=svc['candidate_image_id'] if mode=='candidate' else svc['old_image_id']
        need(r['Image']==expected and co.ops.service_labels(r,svc) and r['Id']==state['containers'][name],'ROUTINE_REPLACEMENT_IDENTITY:'+name)
        labels=r['Config']['Labels'];path=state['overlays'][name]
        need(labels['com.docker.compose.project.config_files'].split(',')==svc['compose_files']+[path] and c.file_digest(P(path))==state['overlay_hashes'][name],'ROUTINE_REPLACEMENT_OVERLAY:'+name)
    return r


def routine_live_config(c,co,new,doc,name,mode,state):
    row=routine_row(c,co,doc,name,mode,state);expected=copy.deepcopy(new)
    expected['SERVICES'][name].update(id=row['Id'],image_id=row['Image'])
    if mode!='old':expected['SERVICES'][name]['compose_config_files']=','.join(co.service(doc,name)['compose_files']+[state['overlays'][name]])
    c.configure(expected)
    try:c.checked_config(name)
    finally:c.configure(new)


def routine_healthy(row):return row['State']['Running'] and not row['State'].get('Restarting') and not row['State'].get('OOMKilled') and row['State'].get('Health',{}).get('Status')=='healthy'


def routine_policy(co,c,row,policy,record):
    name=policy['Name'] or 'no';value=name+(':'+str(policy['MaximumRetryCount']) if name=='on-failure' and policy['MaximumRetryCount'] else '')
    record('restart-policy-intent',{'id':row['Id'],'policy':policy});co.command(c.D+['update','--restart='+value,row['Id']],30)
    need(c.inspect(c.D,'container',row['Id'])['HostConfig']['RestartPolicy']==policy,'ROUTINE_RESTART_POLICY_DRIFT')


def routine_retained(c,doc,exceptions=()):
    for n,b in doc['baseline'].items():
        if n in exceptions:continue
        r=c.inspect(c.D,'container',n);need(r['Id']==b['id'] and r['Image']==b['image_id'] and r['State']['Running'] and r['State']['StartedAt']==b['started_at'] and r['RestartCount']==b['restart_count'] and r['HostConfig']['RestartPolicy']==b['restart_policy'],'ROUTINE_RETAINED_DRIFT:'+n)
        need(r['State'].get('Health',{}).get('Status','none') in (('healthy','none') if n=='zoebuild-app-postgres18' else ('healthy',)),'ROUTINE_RETAINED_HEALTH:'+n)


def routine_ledger(c,co,a,new,doc,applied=False):
    co.db_identity(new);expected=a.migration_inventory(c,new['IMAGES']['app']);ledger=doc['evidence']['ledger'];pending=ledger['pending']
    target={'applied':ledger['applied']+len(pending),'pending':[]} if applied else ledger
    need(sha(canonical(expected))==doc['evidence']['migration_manifest_sha256'] and a.ledger_compare(expected,json.loads(co.admin(co.rehearsal.LEDGER)),[] if applied else [x['name'] for x in pending])==target,'ROUTINE_LEDGER_CHANGED')


def routine_apply_migrations(c,co,a,new,doc,cfg,v,backup,fence,record):
    # Only called inside the existing detached, two-host fenced transaction.
    plan=cfg['migration_plan'];routine_migration_dispatch_guard(v);fence();routine_ledger(c,co,a,new,doc)
    need(co.engine.verify_backup('web',backup)==backup,'ROUTINE_MIGRATION_FRESH_BACKUP')
    co.rehearsal.verify_routine_rehearsal(co.engine,a,new,cfg,doc['retained'],doc['evidence']['migration_rehearsal'])
    roles=doc['evidence']['runtime_database_roles'];credential=co.routine_migration_authority(new,plan,roles)
    need(b'\n' not in credential.strip() and b'\r' not in credential.strip(),'ROUTINE_MIGRATION_CREDENTIAL_LINE')
    pairs=co.rehearsal.routine_preservation_sql(plan)+[(co.rehearsal.FINGERPRINT,co.rehearsal.FINGERPRINT),(CHECKPOINT_SQL,CHECKPOINT_SQL)]
    if fly_policy(doc):
        from application_update import FLY_CHECKPOINT_SQL
        pairs.append((FLY_CHECKPOINT_SQL,FLY_CHECKPOINT_SQL))
        need(routine_checkpoint(co,doc)==v['checkpoint'],'ROUTINE_FLY_PRE_MIGRATION_DRIFT')
    co.rehearsal.routine_schema_preconditions(co.admin,plan)
    before=[co.admin(x) for x,y in pairs]
    fence();need(all(co.stopped(routine_row(c,co,doc,n)) for n in (co.WEB,co.WORKER,co.RECEIVER,co.AUTH)) and routine_workload_idle(co,doc),'ROUTINE_MIGRATION_WRITER_FENCE')
    routine_ledger(c,co,a,new,doc);record('platform-migration-intent',{'pending':plan['pending'],'backup':backup});fence()
    result=subprocess.run(co.ops.migration_command(c,new),input=credential.strip()+b'\n',stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=600);del credential
    need(result.returncode==0,'ROUTINE_PRISMA_FAILED_RECONCILE_LEDGER_NO_AUTO_RETRY')
    routine_ledger(c,co,a,new,doc,applied=True);co.rehearsal.routine_postconditions(co.admin,plan,True)
    co.rehearsal.routine_runtime_privileges(co.admin,plan,roles)
    need([co.admin(y) for x,y in pairs]==before,'ROUTINE_MIGRATION_PRESERVATION_CHANGED')
    if fly_policy(doc):need(routine_checkpoint(co,doc)==v['checkpoint'],'ROUTINE_FLY_POST_MIGRATION_DRIFT')
    if reviewed_pending(doc) or 'retained_publications' in doc.get('evidence',{}) or fly_policy(doc):need(routine_workload_idle(co,doc),'ROUTINE_MIGRATION_PUBLICATION_CHANGED')
    record('platform-migrations-applied',{'count':len(plan['pending']),'pending':plan['pending']})


def routine_migration_dispatch_guard(v):
    events=[e['event'] for e in v['events']]
    need(not any(e.startswith('renewal-redirect-') or e.startswith('occupied-redirect-protocol-') for e in events),'ROUTINE_REDIRECT_FORWARD_REVIEW_REQUIRED')
    need(not any(e in ('platform-migration-intent','platform-migrations-applied') for e in events),'ROUTINE_MIGRATION_DISPATCHED_FORWARD_RECOVERY_REQUIRED')
    if any(e in events for e in ('renewal-refresh-stop-intent','renewal-refresh-billing-acl-intent','renewal-refresh-billing-acl-committed')):
        billing=any(e in events for e in ('renewal-refresh-acl-preflight-proved','renewal-refresh-billing-acl-intent','renewal-refresh-billing-acl-committed'))
        need(not billing or 'renewal-refresh-projection-preflight-proved' not in events,'ROUTINE_RENEWAL_REFRESH_MIXED_PREFLIGHT')
        ordered=(('renewal-refresh-acl-preflight-proved' if billing else 'renewal-refresh-projection-preflight-proved'),'renewal-refresh-stop-intent','renewal-refresh-predecessor-stopped',*(('renewal-refresh-billing-acl-intent','renewal-refresh-billing-acl-committed') if billing else ()),'renewal-refresh-projection-proved','renewal-refresh-remove-intent','renewal-refresh-standby-proved','renewal-handoff-proved')
        need(all(events.count(e)==1 for e in ordered) and [events.index(e) for e in ordered]==sorted(events.index(e) for e in ordered) and v.get('renewal_handoff',{}).get('owner')=='independent','ROUTINE_RENEWAL_REFRESH_OUTCOME_UNCONFIRMED')
    if 'renewal-paired-acl-intent' in events:
        ordered=('renewal-paired-acl-intent','renewal-paired-acl-committed','renewal-paired-environment-installed','renewal-paired-projection-proved','renewal-paired-standby-proved','renewal-handoff-proved')
        need(all(events.count(e)==1 for e in ordered) and [events.index(e) for e in ordered]==sorted(events.index(e) for e in ordered) and v.get('renewal_handoff',{}).get('owner')=='independent','ROUTINE_PAIRED_ACL_OUTCOME_UNCONFIRMED')


def routine_rollback_migration_guard(v):
    need(not any(e['event'] in ('renewal-refresh-stop-intent','renewal-refresh-billing-acl-intent','renewal-refresh-billing-acl-committed') for e in v['events']),'ROUTINE_RENEWAL_REFRESH_STOPPED_FORWARD_REVIEW_REQUIRED')
    need(not any(e['event']=='renewal-paired-acl-intent' for e in v['events']),'ROUTINE_PAIRED_ACL_DISPATCHED_FORWARD_RECOVERY_REQUIRED')
    routine_migration_dispatch_guard(v)


def routine_wait_idle(co,doc,timeout=180):
    deadline=time.monotonic()+timeout
    while not routine_workload_idle(co,doc):need(time.monotonic()<deadline,'ROUTINE_WEB_DRAIN_TIMEOUT');time.sleep(3)


def routine_executor(c,co,a,m,doc,handoff=None):
    user,executor=a.rootless(c,'zoebuild-exec');need(user.pw_uid==doc['evidence']['rootless_uid'],'ROUTINE_EXECUTOR_UID');snapshot=routine_hosting_snapshot(doc)
    if 'retained_hosting' in doc['evidence']:
        need(not c.snapshot(executor),'ROUTINE_RUNNER_EXECUTOR_OCCUPIED');routine_retained_hosting(c,co,m,doc,handoff)
    elif snapshot is None:co.infra_idle(m)
    else:co.infra_idle(m,snapshot)
    need(not c.snapshot(executor),'ROUTINE_EXECUTOR_BUSY')


# Maintenance permits only registered preview leases before fencing. The exact
# executor inventory and complete authenticated Runner counters are independent
# proofs; unknown resources, active builds, sessions, writes, and quarantine deny.
PREVIEW_DRAIN_TIMEOUT_SECONDS=720

def routine_preview_inventory(c,co,admission,a,app,new,doc,row,opened,allowed=None):
    for attempt in range(3):
        try:return routine_preview_inventory_sample(c,co,admission,a,app,new,doc,row,opened,allowed)
        except PreviewInventoryChanged:
            if attempt==2:raise RuntimeError('ROUTINE_PREVIEW_INVENTORY_SAMPLE_CHANGED') from None
            time.sleep(1)

class PreviewInventoryChanged(RuntimeError):pass

def routine_preview_inventory_sample(c,co,admission,a,app,new,doc,row,opened,allowed):
    need(admission.old_path(row)==admission.HOST,'ROUTINE_PREVIEW_GATE_PATH')
    user,executor=a.rootless(c,'zoebuild-exec');app.verify_executor_socket(user)
    need(user.pw_uid==doc['evidence']['rootless_uid'],'ROUTINE_EXECUTOR_UID')
    routine_retained_hosting(c,co,new,doc)
    before=c.snapshot(executor);v=admission.old_counters(c,row,opened)
    if not admission.preview_only_snapshot(v,opened):return None
    if c.snapshot(executor)!=before:raise PreviewInventoryChanged()
    if allowed is None and (v['previews']['closing'] or len(before)!=v['previews']['totalReserved']):return None
    if allowed is not None:
        need(all(i in allowed and allowed[i][:2]==x[:2] and allowed[i][3]==x[3] and (allowed[i][2] or not x[2]) for i,x in before.items()),'ROUTINE_PREVIEW_INVENTORY_DRIFT')
        # The registry retains its reservation through workspace/DB-relay cleanup.
        need(len(before)<=v['previews']['totalReserved'],'ROUTINE_PREVIEW_UNREGISTERED_CONTAINER')
    runs=set()
    for ident,identity in before.items():
        try:r=c.inspect(executor,'container',ident)
        except subprocess.CalledProcessError:
            if c.snapshot(executor)!=before:raise PreviewInventoryChanged() from None
            raise
        state=r['State'];labels=r['Config'].get('Labels') or {};run=labels.get('com.zoeskoul.runner.tanstack-run','')
        if (r['Image'],state['StartedAt'],state['Running'],r['RestartCount'])!=identity:raise PreviewInventoryChanged()
        # Existing lifecycle owns these containers, not the deploy script.
        if not (HEX.fullmatch(ident) and r['Id']==ident and labels.get('com.zoeskoul.runner')=='true' and labels.get('com.zoeskoul.runner.purpose')=='tanstack-start-preview' and re.fullmatch(r'[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}',run) and run not in runs and not any(state.get(k) for k in ('Paused','Restarting','OOMKilled')) and (state['Running'] or allowed is not None)):
            return None
        runs.add(run)
    if c.snapshot(executor)!=before:raise PreviewInventoryChanged()
    return {'inventory':before,'idle':admission.idle_snapshot(v,opened) and not before}


def routine_preview_readiness(c,co,a,app,new,doc):
    import runner_admission as admission
    row=c.inspect(c.D,'container',co.RUNNER)
    evidence=routine_preview_inventory(c,co,admission,a,app,new,doc,row,True)
    return evidence is not None


def routine_overlay(d,c,co,doc,svc,mode,fence,record,state):
    overlay=d/'routine-overlays';overlay.mkdir(mode=0o700,exist_ok=True);safe(overlay,True)
    cid=co.ops.recreate_stopped(c,doc,svc,overlay,mode,fence,record)
    name=svc['name'];path=overlay/(name+'-'+mode+'.json')
    state.setdefault('containers',{})[name]=cid;state.setdefault('overlays',{})[name]=str(path);state.setdefault('overlay_hashes',{})[name]=c.file_digest(path)
    routine_save(d,state);return cid


def routine_start_original(c,co,doc,name,record):
    row=routine_row(c,co,doc,name);need(co.stopped(row),'ROUTINE_ORIGINAL_NOT_STOPPED:'+name)
    record('original-start-intent',{'name':name,'id':row['Id']});co.command(c.D+['start',row['Id']],60)
    deadline=time.monotonic()+300
    while True:
        r=routine_row(c,co,doc,name);need(r['State']['Running'],'ROUTINE_ORIGINAL_EXITED:'+name)
        if routine_healthy(r):break
        need(time.monotonic()<deadline,'ROUTINE_ORIGINAL_HEALTH_TIMEOUT:'+name);time.sleep(2)
    routine_policy(co,c,r,doc['baseline'][name]['restart_policy'],record);record('original-started',{'name':name,'id':r['Id']});return r['Id']


def defer_renewal_runner_stop(cfg,doc):
    if not (cfg.get('runtime_policy',{}).get('hosted_renewal') and doc['component_selected']):return False
    e=doc['evidence'];need(e.get('renewal_retained_infra') is True and 'gateway_transition_preflight' not in e,'ROUTINE_COMBINED_RENEWAL_NOT_RETAINED')
    return True


def deferred_runner_identity(row,doc,name):
    base=doc['baseline'][name]
    need(row['State']['StartedAt']==base['started_at'] and row['RestartCount']==base['restart_count'] and routine_healthy(row),'ROUTINE_DEFERRED_RUNNER_IDENTITY')


def routine_static_selected(c,m,cfg,pins,doc,v,binding):
    import hosting_upgrade as hosting,renewal_coordinator as renewal
    plan=routine_hosted_plan(c,m,cfg,pins,doc,binding)
    receipt=v.get('static_runtime_selected')
    need(isinstance(receipt,dict) and set(receipt)=={'plan_sha256','snapshot','policy_sha256'} and receipt['plan_sha256']==binding['result']['plan_sha256'],'ROUTINE_HOSTED_SELECTED_RECEIPT')
    expected=doc['evidence']['retained_hosting']
    redirect=v.get('renewal_handoff',{}).get('redirect_gateway')
    if redirect:
        need(renewal.redirect_static_selected(c,m,cfg,expected,redirect,plan,receipt['policy_sha256'])==receipt['snapshot'],'ROUTINE_HOSTED_REDIRECT_SELECTED_DRIFT')
    else:
        hosting.validate_static_selected_snapshot(plan,expected,receipt['snapshot'],policy_sha256=receipt['policy_sha256'])
        need(renewal.existing_infra(c,m,cfg,receipt['snapshot'])==receipt['snapshot'],'ROUTINE_HOSTED_SELECTED_DRIFT')
    return receipt



def routine_database_runtime_authority(c,m,cfg,doc,v,plan,probe_web):
    import renewal_coordinator as renewal
    need(callable(probe_web),'ROUTINE_DATABASE_RUNTIME_PEER_REQUIRED')
    original=doc['evidence']['retained_hosting'];handoff=v.get('renewal_handoff') or {}
    redirect=handoff.get('redirect_gateway');policy=cfg.get('runtime_policy') or {}
    need(plan['version']==2 and renewal.v154_transition(cfg) and isinstance(redirect,dict) and
         {k:x for k,x in handoff.items() if k!='redirect_gateway'}=={'phase':'independent-proved','retained_existing':True,'owner':{'owner':'independent'},'snapshot_sha256':sha(canonical(original))},'ROUTINE_DATABASE_RUNTIME_HANDOFF_SCOPE')
    request=renewal.database_runtime_scope(cfg,original['active']);db=policy['database_rollout']
    need(plan.get('databaseCoverage')==db['databaseCoverage'] and request['database_coverage']==db['databaseCoverage']['sha256'],'ROUTINE_DATABASE_RUNTIME_PLAN_SCOPE')
    expected=redirect['after']
    need(expected['active']==original['active'] and expected['controllerPins']==policy['v154_controller_transition']['controller_pins'],'ROUTINE_DATABASE_RUNTIME_CONTROLLER_SCOPE')
    def verify(chosen):
        need(chosen==plan,'ROUTINE_DATABASE_RUNTIME_PLAN_SCOPE')
        renewal.redirect_control_selected(c,m,cfg,original,redirect)
        return renewal.database_rollout_renewal_proof(c,m,plan,expected,db['serviceIdentity'],probe_web)
    return verify


def routine_database_resume_attempts(plan,digest,v):
    import hosting_upgrade as hosting
    need(plan.get('version')==2 and v.get('status') in ('running','blocked','interrupted-or-inactive') and
         v.get('phase')=='replace' and v.get('prior')=='fenced' and v.get('static_runtime_selected') is None and
         sum(e['event']=='hosted-runtime-switch-intent' and e['details']=={'planSha256':digest} for e in v['events'])==1,'ROUTINE_DATABASE_RUNTIME_RESUME_HISTORY')
    return hosting.database_rollout_attempts(plan,digest,v['events'])

def routine_static_switch(d,m,cfg,pins,doc,v,binding,c,co,admission,a,new,svc,record,*,probe_web=None,resume=False):
    import hosting_upgrade as hosting,renewal_coordinator as renewal
    need(not cfg.get('runtime_policy',{}).get('retain_published_runtimes'),'RETAIN_PUBLISHED_RUNTIMES_MUTATION_DENIED')
    handoff=v.get('renewal_handoff') or {};original=doc['evidence']['retained_hosting'];redirect=handoff.get('redirect_gateway')
    need({k:x for k,x in handoff.items() if k!='redirect_gateway'}=={'phase':'independent-proved','retained_existing':True,'owner':{'owner':'independent'},'snapshot_sha256':sha(canonical(original))} and v.get('static_runtime_selected') is None,'ROUTINE_HOSTED_RENEWAL_FENCE')
    need(type(resume) is bool,'ROUTINE_DATABASE_RUNTIME_RESUME_SCOPE')
    if not resume:renewal.retained_proof(c,new,doc,handoff)
    plan=routine_hosted_plan(c,m,cfg,pins,doc,binding,live=not redirect and not resume);digest=binding['result']['plan_sha256']
    db_authority=routine_database_runtime_authority(c,new,cfg,doc,v,plan,probe_web) if plan['version']==2 else None
    need((db_authority is not None or not resume) and (probe_web is None or db_authority is not None),'ROUTINE_DATABASE_RUNTIME_RESUME_SCOPE')
    attempted=()
    if resume:attempted=routine_database_resume_attempts(plan,digest,v)
    expected=redirect['after'] if redirect else original
    code=P(expected['controller']);authority=code if redirect or renewal.settings(cfg).get('retained_redirect_controller_pins') else renewal.candidate_control(renewal.settings(cfg))
    authority_pins=expected['controllerPins'] if authority==code else renewal.settings(cfg)['compatibility']['candidate']
    candidate_policy={k:x for k,x in plan['newConfig'].items() if k!='projects'}
    policy_pin=sha((json.dumps(candidate_policy,sort_keys=True,indent=2)+'\n').encode())
    def fence():
        routine_gateway_fence(c,co,admission,a,doc,svc,'candidate' if cfg.get('runner') else 'old',v)
        need(renewal.owner.marker()==b'independent\n','ROUTINE_HOSTED_OWNER_DRIFT')
        need(hosting.old_controller_pins(code)==expected['controllerPins'],'ROUTINE_HOSTED_CONTROLLER_DRIFT')
        need(hosting.old_controller_pins(authority)==authority_pins,'ROUTINE_HOSTED_CONTROL_DRIFT')
        for path,pin in expected['configSha256'].items():
            if path!=str(hosting.POLICY):need(c.file_digest(P(path))==pin,'ROUTINE_HOSTED_CONFIG_DRIFT')
        hosting.no_publication_mutation_inflight(m['HOSTING_UID'],code,authority if code!=authority else None)
    def routes(chosen,restored):
        need(chosen==plan and restored is False,'ROUTINE_HOSTED_ROUTES_SCOPE')
        fence()
        # Exact route ownership and grants must have renewed on the new image
        # before any live request. Retry only read-only verification.
        deadline=time.monotonic()+30
        while True:
            try:
                selected=renewal.redirect_static_selected(c,new,cfg,original,redirect,plan,policy_pin) if redirect else renewal.existing_infra(c,new,cfg)
                hosting.validate_static_selected_snapshot(plan,expected,selected,policy_sha256=policy_pin)
                break
            except (RuntimeError,OSError,subprocess.SubprocessError):
                need(time.monotonic()<deadline,'ROUTINE_HOSTED_RENEWAL_UNCONFIRMED');time.sleep(1)
        return hosting.verify_static_routes(c,m,plan,expected,fence)
    fence()
    if db_authority:hosting.database_rollout_authority(plan,db_authority)
    record('hosted-runtime-switch-resume-intent' if resume else 'hosted-runtime-switch-intent',{'planSha256':digest})
    if db_authority:
        hosting.static_rollout_switch(c,m,plan,digest,d,fence,record,routes,resume=resume,attempted=attempted,verify_database_renewal=db_authority)
        hosting.database_rollout_authority(plan,db_authority)
    else:hosting.static_rollout_switch(c,m,plan,digest,d,fence,record,routes)
    if redirect:
        fence();selected=renewal.redirect_static_selected(c,new,cfg,original,redirect,plan,policy_pin)
        proof=hosting.static_rollout_worker(c,new,{'mode':'proof','plan':plan,'sha256':digest,'restored':False},fence,lambda *_:need(False,'ROUTINE_REDIRECT_STATIC_PROOF_MUTATION'))
        need(proof=={'planSha256':digest,'restored':False,'image':plan['newConfig']['image'],'revision':plan['newConfig']['revision'],'activeProjects':len(plan['projects'])},'ROUTINE_REDIRECT_STATIC_RUNTIME_PROOF')
        need(renewal.redirect_static_selected(c,new,cfg,original,redirect,plan,policy_pin)==selected,'ROUTINE_REDIRECT_STATIC_RUNTIME_DRIFT')
    else:selected=hosting.prove_static_selected(c,new,cfg,plan,digest,expected,policy_pin,fence)
    if db_authority:hosting.database_rollout_authority(plan,db_authority)
    routine_save(d,v,static_runtime_selected={'plan_sha256':digest,'snapshot':selected,'policy_sha256':policy_pin})
    record('hosted-runtime-selected',{'planSha256':digest,'snapshotSha256':sha(canonical(selected))})


def platform_retained_learning(c,cfg):
    # This release shares the Runner image across separate deployment tracks.
    # A routine Build update may never silently stand in for Learning enrollment.
    if (cfg.get('release')!='5e2cf00959a7cc9d093cc79cc5479e810899bc14'
            or not (cfg.get('runtime_policy') or {}).get('retain_published_runtimes')):
        return
    row=c.inspect(c.D,'container','zoeskoul-learning-runner-1')
    mounts=[m for m in row['Mounts'] if m['Destination']=='/run/learning-release-admission']
    need(len(mounts)==1 and mounts[0]['Type']=='bind' and not mounts[0]['RW']
         and mounts[0]['Source']=='/etc/zoe-housekeeper/learning-runner-admission'
         and row['Config']['Image']==cfg['runner'] and routine_healthy(row),
         'PLATFORM_LEARNING_ENROLLMENT_REQUIRED')
    image=c.inspect(c.D,'image',cfg['runner'])
    need(image['Id']==row['Image'] and cfg['runner'] in image['RepoDigests'] and
         image['Config']['Labels']['org.opencontainers.image.revision']==cfg['release'],
         'PLATFORM_LEARNING_CANDIDATE_DRIFT')


def routine_infra_proof(d,m,cfg,pins,role,s,doc,v):
    engine,c,co,admission,a,app=routine_modules();new=routine_current(d,m,cfg,pins,role,s,doc)
    platform_retained_learning(c,cfg)
    status=v['status'];phase=v.get('phase');active=bool(phase and co.unit_active(routine_unit(s,role,phase)))
    handoff=v.get('renewal_handoff');binding=routine_hosted_binding(cfg,pins)
    if handoff and handoff.get('phase')!='independent-proved':return 'blocked',False,False
    if status in ROUTINE_ACTIVE and not active:status='interrupted-or-inactive'
    if status in ('new','drain-aborted'):
        live=routine_live(m,cfg,role,doc);return status,active,live['maintenance_ready'] if status=='new' else False
    if status in ('fenced','ready','opened','restored','rolled-back'):
        routine_plan_files(c,co,doc);routine_retained(c,doc,(co.RUNNER,));svc=co.service(doc,co.RUNNER)
        mode=v['restored_mode'] if status in ('restored','rolled-back') else 'old' if not doc['component_selected'] or status=='fenced' else 'candidate'
        row=routine_row(c,co,doc,co.RUNNER,mode,v);opened=status in ('opened','rolled-back')
        need(admission.check_dir(admission.HOST) is opened,'ROUTINE_INFRA_ADMISSION_DRIFT')
        deferred=status=='fenced' and defer_renewal_runner_stop(cfg,doc)
        if deferred:deferred_runner_identity(row,doc,co.RUNNER)
        if status=='fenced' and doc['component_selected'] and not deferred:need(co.stopped(row),'ROUTINE_INFRA_NOT_FENCED')
        else:
            need(routine_healthy(row),'ROUTINE_INFRA_UNHEALTHY');routine_live_config(c,co,new,doc,co.RUNNER,mode,v);admission.probe(c,dict(svc,candidate_image_id=row['Image']),row['Id'],opened)
        if mode=='candidate' and a.preview_runner_environment(cfg.get('runtime_policy')):
            a.verify_preview_runner_live(row,cfg['runtime_policy']);a.verify_renderer_available(c,cfg['runtime_policy'])
        if binding and cfg.get('runtime_policy',{}).get('retain_published_runtimes') and status in ('ready','opened'):
            need(not v.get('static_runtime_selected') and handoff,'RETAIN_PUBLISHED_RUNTIMES_MUTATION_DENIED')
            routine_retained_hosting(c,co,new,doc,handoff)
            if not opened:
                u,executor=a.rootless(c,'zoebuild-exec');need(u.pw_uid==doc['evidence']['rootless_uid'] and not c.snapshot(executor),'ROUTINE_EXECUTOR_BUSY')
                need(admission.old_snapshot(c,row,False),'ROUTINE_CLOSED_RUNNER_NOT_IDLE')
        elif binding and status in ('ready','opened'):
            routine_static_selected(c,new,cfg,pins,doc,v,binding)
            if not opened:
                u,executor=a.rootless(c,'zoebuild-exec');need(u.pw_uid==doc['evidence']['rootless_uid'] and not c.snapshot(executor),'ROUTINE_EXECUTOR_BUSY')
                need(admission.old_snapshot(c,row,False),'ROUTINE_CLOSED_RUNNER_NOT_IDLE')
        elif not opened:
            if handoff:routine_executor(c,co,a,new,doc,handoff)
            else:routine_executor(c,co,a,new,doc)
            if row['State']['Running']:need(admission.old_snapshot(c,row,False),'ROUTINE_CLOSED_RUNNER_NOT_IDLE')
        if cfg.get('hosting_plan'):
            import hosting_upgrade as hosting
            hosting.controller_proof(c,m,doc['evidence']['hosting_plan'],app.HERE/'hosting.tar.gz',cfg['hosting_plan'],status in ('ready','opened'),check_snapshot=not opened)
        return status,active,not opened
    return status,active,False


def routine_gateway_fence(c,co,admission,a,doc,svc,mode,v):
    # The gateway transaction owns its changing listener and hosting proofs.
    # Keep the independent Runner and executor fences in force throughout.
    routine_plan_files(c,co,doc)
    routine_retained(c,doc,(co.RUNNER,))
    need(not admission.check_dir(admission.HOST),'ROUTINE_GATE_NOT_CLOSED')
    row=routine_row(c,co,doc,co.RUNNER,mode,v)
    need(routine_healthy(row),'ROUTINE_GATEWAY_RUNNER_HEALTH')
    user,executor=a.rootless(c,'zoebuild-exec')
    need(user.pw_uid==doc['evidence']['rootless_uid'] and not c.snapshot(executor),'ROUTINE_GATEWAY_EXECUTOR_BUSY')
    admission.probe(c,dict(svc,candidate_image_id=row['Image']),row['Id'],False)
    return row



def routine_database_runtime_required(cfg):
    policy=cfg.get('runtime_policy') or {}
    return bool(policy.get('database_rollout') and not policy.get('retain_published_runtimes') and not cfg.get('migration_plan'))

def routine_infra_run(d,m,cfg,pins,role,s,doc,v,phase,record,*,probe_web=None):
    engine,c,co,admission,a,app=routine_modules();new=routine_current(d,m,cfg,pins,role,s,doc);svc=co.service(doc,co.RUNNER)
    binding=routine_hosted_binding(cfg,pins)
    selected=doc['component_selected'];prior=v['prior'];need(phase in ROUTINE_PHASES and prior==ROUTINE_PHASES[phase][0],'ROUTINE_INFRA_PHASE_ORDER')
    database_phase=routine_database_runtime_required(cfg) and phase in ('replace','open')
    need(callable(probe_web)==database_phase and (not database_phase or binding),'ROUTINE_DATABASE_RUNTIME_PEER_REQUIRED')
    database_plan=routine_hosted_plan(c,m,cfg,pins,doc,binding) if database_phase else None
    db_authority=routine_database_runtime_authority(c,new,cfg,doc,v,database_plan,probe_web) if database_phase else None
    def unchanged():
        routine_plan_files(c,co,doc);routine_retained(c,doc,(co.RUNNER,))
        if binding and v.get('static_runtime_selected'):
            u,executor=a.rootless(c,'zoebuild-exec');need(u.pw_uid==doc['evidence']['rootless_uid'] and not c.snapshot(executor),'ROUTINE_EXECUTOR_BUSY')
            routine_static_selected(c,new,cfg,pins,doc,v,binding)
        elif v.get('renewal_handoff'):routine_executor(c,co,a,new,doc,v['renewal_handoff'])
        else:routine_executor(c,co,a,new,doc)
    def closed():
        unchanged();need(not admission.check_dir(admission.HOST),'ROUTINE_GATE_NOT_CLOSED')
        if db_authority:
            import hosting_upgrade as hosting
            hosting.database_rollout_authority(database_plan,db_authority)
    if phase=='fence':
        need(routine_live(m,cfg,role,doc)['maintenance_ready'],'ROUTINE_INFRA_BUSY')
        row=lambda:routine_row(c,co,doc,co.RUNNER)
        original=row()
        if selected and a.renderer_settings(cfg.get('runtime_policy')):
            a.verify_renderer_available(c,cfg['runtime_policy']);a.verify_retained_renderer(c,cfg['runtime_policy'],original)
        initial=routine_preview_inventory(c,co,admission,a,app,new,doc,original,True)
        need(initial is not None,'ROUTINE_PREVIEW_DRAIN_NOT_READY')
        def preview_guard(current,opened):
            routine_plan_files(c,co,doc);routine_retained(c,doc,(co.RUNNER,))
            need(current['Id']==original['Id'] and current['Image']==original['Image'] and current['State']['StartedAt']==original['State']['StartedAt'],'ROUTINE_PREVIEW_RUNNER_CHANGED')
            sample=routine_preview_inventory(c,co,admission,a,app,new,doc,current,opened,initial['inventory'])
            need(sample is not None,'ROUTINE_PREVIEW_DRAIN_UNSAFE')
            return sample['idle']
        try:
            guard=admission.drain_old(c,row,unchanged,record,timeout=PREVIEW_DRAIN_TIMEOUT_SECONDS,preview_guard=preview_guard,retire_preview=lambda current:admission.request_preview_drain(c,current))
        except admission.PreviewDrainTimeout:
            # Exact original Runner, no replacement attempted. Only a proven
            # bounded drain timeout permits restoration of its existing gate.
            # Other errors retain the fence and require reconciliation.
            def restore_guard():preview_guard(row(),False)
            record('preview-drain-timeout-restore-intent');restore_guard()
            admission.change_gate(c,dict(svc,candidate_image_id=original['Image']),original['Id'],True,restore_guard,record)
            record('preview-drain-timeout-restored');routine_save(d,v,status='drain-aborted',finished=engine.now());return
        if selected and not defer_renewal_runner_stop(cfg,doc):co.stop_old(new,co.RUNNER,record,guard)
        else:
            guard()
            if defer_renewal_runner_stop(cfg,doc):
                deferred_runner_identity(row(),doc,co.RUNNER);record('old-runner-stop-deferred-for-retained-renewal',{'id':row()['Id']})
    elif phase=='replace':
        closed()
        if selected:
            if a.renderer_settings(cfg.get('runtime_policy')):
                a.verify_renderer_available(c,cfg['runtime_policy'])
                a.verify_retained_renderer(c,cfg['runtime_policy'],routine_row(c,co,doc,co.RUNNER))
            if defer_renewal_runner_stop(cfg,doc):
                handoff=v.get('renewal_handoff') or {};need(handoff.get('phase')=='independent-proved' and handoff.get('retained_existing') is True and handoff.get('owner')=={'owner':'independent'},'ROUTINE_COMBINED_RENEWAL_PROOF_REQUIRED')
                def stop_guard():
                    closed();row=routine_row(c,co,doc,co.RUNNER);deferred_runner_identity(row,doc,co.RUNNER)
                    need(admission.old_snapshot(c,row,False),'ROUTINE_COMBINED_RUNNER_DRAIN_LOST')
                stop_guard();co.stop_old(new,co.RUNNER,record,stop_guard);closed()
            need(co.stopped(routine_row(c,co,doc,co.RUNNER)),'ROUTINE_INFRA_ORIGINAL_NOT_STOPPED')
            cid=routine_overlay(d,c,co,doc,svc,'candidate',closed,record,v)
            co.command(c.D+['update','--restart=no',cid],30);co.ops.start_prepared(c,doc,svc,cid,'candidate',closed,record,timeout=300)
        else:need(routine_healthy(routine_row(c,co,doc,co.RUNNER)),'ROUTINE_RETAINED_RUNNER_HEALTH')
        closed()
        if cfg.get('hosting_plan'):
            import hosting_upgrade as hosting,coordinator_peer as peer
            settings=cfg['hosting_plan'];bundle=app.HERE/'hosting.tar.gz';details=doc['evidence']['hosting_plan']
            need(hosting.prepare_admitted_plan(c,m,bundle,settings)==details,'ROUTINE_HOSTING_PLAN_DRIFT')
            peer.install_exact(d/'hosting.tar.gz',bundle.read_bytes());closed()
            hosting.switch_admitted_only(c,{**m,'BUNDLE_SHA':settings['bundle_sha256']},details,d,closed,record)
            hosting.controller_proof(c,m,details,bundle,settings,True,True);closed()
        if v.get('renewal_handoff') and 'gateway_transition_preflight' in doc['evidence']:
            import renewal_coordinator as renewal
            # The old gateway is deliberately replaced during this scoped
            # subtransaction. Keep every other fence and identity check live.
            def gateway_fence():
                routine_gateway_fence(c,co,admission,a,doc,svc,'candidate' if selected else 'old',v)
            closed();receipt=renewal.upgrade_gateway(c,new,doc,v['renewal_handoff'],d,gateway_fence,record);routine_save(d,v,renewal_handoff=receipt);closed()
        if binding and cfg.get('runtime_policy',{}).get('retain_published_runtimes'):
            need(not v.get('static_runtime_selected') and not v.get('renewal_handoff',{}).get('redirect_gateway'),'RETAIN_PUBLISHED_RUNTIMES_MUTATION_DENIED')
            closed();record('published-runtime-replacement-deferred',{'planSha256':binding['result']['plan_sha256']})
        elif binding:
            need((not selected or v.get('renewal_handoff',{}).get('redirect_gateway') or cfg.get('runtime_policy',{}).get('coordinated_release') is True) and not cfg.get('hosting_plan'),'ROUTINE_HOSTED_SWITCH_SCOPE')
            closed()
            if database_phase:routine_static_switch(d,m,cfg,pins,doc,v,binding,c,co,admission,a,new,svc,record,probe_web=probe_web)
            else:routine_static_switch(d,m,cfg,pins,doc,v,binding,c,co,admission,a,new,svc,record)
            closed()
    elif phase=='open':
        closed()
        if binding:
            import hosting_upgrade as hosting
            plan=routine_hosted_plan(c,m,cfg,pins,doc,binding)
            expected=v.get('renewal_handoff',{}).get('redirect_gateway',{}).get('after',doc['evidence']['retained_hosting'])
            need(hosting.verify_static_routes(c,m,plan,expected,closed),'ROUTINE_HOSTED_PREOPEN_ROUTES')
        if cfg.get('hosting_plan'):
            import hosting_upgrade as hosting
            hosting.controller_proof(c,m,doc['evidence']['hosting_plan'],app.HERE/'hosting.tar.gz',cfg['hosting_plan'],True,True)
        row=routine_row(c,co,doc,co.RUNNER,'candidate' if selected else 'old',v);need(routine_healthy(row),'ROUTINE_RUNNER_OPEN_HEALTH')
        def ready_to_open():
            closed()
            if selected and a.preview_runner_environment(cfg.get('runtime_policy')):
                current=routine_row(c,co,doc,co.RUNNER,'candidate',v)
                a.verify_preview_runner_live(current,cfg['runtime_policy']);a.verify_renderer_available(c,cfg['runtime_policy'])
                a.check_preview_budget_headroom(cfg['runtime_policy'])
        admission.change_gate(c,dict(svc,candidate_image_id=row['Image'],require_preview_storage=selected),row['Id'],True,ready_to_open,record)
        if selected:routine_policy(co,c,row,doc['baseline'][co.RUNNER]['restart_policy'],record)
    if phase=='open' and 'retained_hosting' in doc.get('evidence',{}):
        if binding and not cfg.get('runtime_policy',{}).get('retain_published_runtimes'):
            receipt=routine_static_selected(c,new,cfg,pins,doc,v,binding)
            record('retained-hosting-preserved',{'snapshotSha256':sha(canonical(receipt['snapshot']))})
        else:
            if v.get('renewal_handoff'):routine_retained_hosting(c,co,new,doc,v['renewal_handoff'])
            else:routine_retained_hosting(c,co,new,doc)
            record('retained-hosting-preserved',{'snapshotSha256':sha(canonical(doc['evidence']['retained_hosting']))})
    routine_save(d,v,status=ROUTINE_PHASES[phase][1],finished=engine.now());routine_infra_proof(d,m,cfg,pins,role,s,doc,v)


def routine_paired_preflight(d,m,cfg,pins,role,s,doc):
    import renewal_coordinator as renewal
    prior=doc.get('evidence',{}).get('renewal_retained_web')
    if prior is None:return
    need(role=='web','ROUTINE_RENEWAL_PREFLIGHT_ROLE')
    if not renewal.replacement_mode(cfg,prior):
        renewal.retained_web_review(d,m,cfg,doc,retained_active(doc['evidence']['retained_publications']))
        print('ROUTINE_RETAINED_RENEWAL_PREFLIGHT=PASS NO_OWNER_OR_ACL_WRITES=YES',flush=True)
        return
    engine,c,co,admission,a,app=routine_modules();routine_current(d,m,cfg,pins,role,s,doc)
    def ready():
        routine_plan_files(c,co,doc);routine_retained(c,doc)
        routine_wait_fly_observation(co,doc,routine_workload_idle(co,doc),'ROUTINE_RENEWAL_PREFLIGHT_BUSY')
        if doc['evidence'].get('ingress_enrolled'):
            row=routine_row(c,co,doc,co.SIGNER);need(a.ingress_probe(c,a.ingress_identity(row))['status']=='open','ROUTINE_RENEWAL_PREFLIGHT_INGRESS')
    renewal.web_handoff(d,m,cfg,s,doc,retained_active(doc['evidence']['retained_publications']),ready,lambda *args:None,preflight=True)
    print('ROUTINE_PAIRED_RENEWAL_PREFLIGHT=PASS NO_OWNER_OR_ACL_WRITES=YES',flush=True)


def routine_renewal_runner_guard(c,co,admission,a,app,new,doc,preflight):
    routine_plan_files(c,co,doc);routine_retained(c,doc,(co.RUNNER,))
    need(admission.check_dir(admission.HOST)==preflight,'ROUTINE_RENEWAL_RUNNER_FENCE')
    row=routine_row(c,co,doc,co.RUNNER);need(routine_healthy(row),'ROUTINE_RENEWAL_RUNNER_HEALTH')
    if defer_renewal_runner_stop(doc.get('release',{}),doc):deferred_runner_identity(row,doc,co.RUNNER)
    if preflight:
        # Read-only readiness is not the post-drain zero-work fence. Reuse
        # the exact preview inventory contract used by the maintenance drain.
        need(routine_preview_inventory(c,co,admission,a,app,new,doc,row,True) is not None,'ROUTINE_RENEWAL_PREVIEW_NOT_READY')
    else:
        need(admission.old_snapshot(c,row,False),'ROUTINE_RENEWAL_RUNNER_IDLE')
        u,ex=a.rootless(c,'zoebuild-exec');need(u.pw_uid==doc['evidence']['rootless_uid'] and not c.snapshot(ex),'ROUTINE_RENEWAL_EXECUTOR_BUSY')


def routine_renewal_endpoint(d,m,cfg,pins,role,s,doc,q,preflight=False):
    import contextlib,renewal_coordinator as renewal
    engine,c,co,admission,a,app=routine_modules();need(role=='infra' and renewal.settings(cfg) is not None,'ROUTINE_RENEWAL_ENDPOINT_SCOPE')
    mode=renewal.infra_mode(cfg,doc,q)
    renewal.validate_request(q,s,doc['evidence']['retained_hosting']['active'],mode,preflight,cfg=cfg)
    if not preflight:routine_require_approval(d,s,cfg)
    else:need(mode in renewal.REPLACEMENT_MODES,'ROUTINE_RENEWAL_PREFLIGHT_MODE')
    fd=engine.lock(engine.BASE/'deployment.lock')
    try:
        v=routine_state(d,s,role);routine_assert_no_other(engine,d);need(v['status']==('new' if preflight else 'fenced') and not v.get('renewal_handoff') and not co.unit_active(routine_unit(s,role,'fence')),'ROUTINE_RENEWAL_PHASE_ORDER')
        new=routine_current(d,m,cfg,pins,role,s,doc)
        def fence():
            routine_renewal_runner_guard(c,co,admission,a,app,new,doc,preflight)
        trace=renewal.diagnostics(d,'preflight' if preflight else 'handoff')
        ch=renewal.Channel(sys.stdin.fileno(),sys.stdout.fileno(),time.monotonic()+(1795 if renewal.controller_transition(cfg) and not preflight else 295));server=renewal.Server(ch,q['nonce'],trace)
        with contextlib.redirect_stdout(sys.stderr):
            try:
                fence();routine_retained_hosting(c,co,new,doc)
                if preflight:
                    renewal.infra_preflight(new,cfg,doc,q,server,fence,trace);trace('preflight-passed');return
                record=routine_record(d,v);routine_save(d,v,renewal_handoff={'phase':'running'});record('renewal-handoff-infra-intent')
                renewal.infra_handoff(d,new,cfg,doc,q,server,fence,record,lambda evidence:routine_save(d,v,renewal_handoff=evidence))
            except BaseException as exc:
                trace('endpoint-failed',exc)
                if not preflight and v.get('renewal_handoff'):routine_save(d,v,status='blocked',error='ROUTINE_RENEWAL_HANDOFF_REVIEW')
                raise
    finally:os.close(fd)



def routine_database_infra_resume(d,m,cfg,pins,role,s,doc,v,record,probe_web):
    """Resume only the already journaled hosted-runtime subtransaction.

    Runner recreation and controller selection are never replayed. The normal
    switch verifies the saved runtime originals and reconstructs attempted
    project identities from the journal. A lost terminal response instead
    requires a fresh selected-runtime and renewal proof.
    """
    import hosting_upgrade as hosting
    engine,c,co,admission,a,app=routine_modules();new=routine_current(d,m,cfg,pins,role,s,doc)
    binding=routine_hosted_binding(cfg,pins);need(binding and routine_database_runtime_required(cfg),'ROUTINE_DATABASE_RUNTIME_RESUME_SCOPE')
    plan=routine_hosted_plan(c,m,cfg,pins,doc,binding);digest=binding['result']['plan_sha256']
    authority=routine_database_runtime_authority(c,new,cfg,doc,v,plan,probe_web)
    svc=co.service(doc,co.RUNNER);mode='candidate' if doc['component_selected'] else 'old'
    row=routine_gateway_fence(c,co,admission,a,doc,svc,mode,v)
    routine_live_config(c,co,new,doc,co.RUNNER,mode,v)
    need(admission.old_snapshot(c,row,False),'ROUTINE_DATABASE_RESUME_RUNNER_BUSY')
    if mode=='candidate' and a.preview_runner_environment(cfg.get('runtime_policy')):
        a.verify_preview_runner_live(row,cfg['runtime_policy']);a.verify_renderer_available(c,cfg['runtime_policy'])
    hosting.database_rollout_authority(plan,authority)
    need(v.get('phase')=='replace' and v.get('prior')=='fenced','ROUTINE_DATABASE_RUNTIME_RESUME_HISTORY')
    if v.get('static_runtime_selected') is not None:
        need(v['status'] in ('ready','blocked','running','interrupted-or-inactive'),'ROUTINE_DATABASE_RUNTIME_RESUME_HISTORY')
        # The selected receipt is durable but not sufficient alone. Verify
        # the exact live snapshot, routes and newly authenticated grant proof.
        routine_static_selected(c,new,cfg,pins,doc,v,binding)
        expected=v['renewal_handoff']['redirect_gateway']['after']
        def fence():
            routine_gateway_fence(c,co,admission,a,doc,svc,mode,v)
            hosting.database_rollout_authority(plan,authority)
        need(hosting.verify_static_routes(c,m,plan,expected,fence),'ROUTINE_DATABASE_RESUME_ROUTES')
    else:
        routine_database_resume_attempts(plan,digest,v)
        routine_static_switch(d,m,cfg,pins,doc,v,binding,c,co,admission,a,new,svc,record,probe_web=probe_web,resume=True)
    hosting.database_rollout_authority(plan,authority)
    # Check the full terminal proof before publishing a ready status.
    need(routine_infra_proof(d,m,cfg,pins,role,s,doc,{**v,'status':'ready'})==('ready',False,True),'ROUTINE_DATABASE_RUNTIME_PHASE_RESULT')
    record('database-runtime-recovery-verified',{'planSha256':digest});routine_save(d,v,status='ready',finished=engine.now())


def routine_database_runtime_endpoint(d,m,cfg,pins,role,s,doc,q):
    import contextlib,renewal_coordinator as renewal
    engine,c,co,admission,a,app=routine_modules()
    renewal.validate_database_runtime_request(q,s)
    need(role=='infra' and routine_database_runtime_required(cfg),'ROUTINE_DATABASE_RUNTIME_PEER_SCOPE')
    routine_require_approval(d,s,cfg)
    phase=q['phase'];resume=phase=='resume-replace';prior,target=ROUTINE_PHASES['replace' if resume else phase]
    fd=engine.lock(engine.BASE/'deployment.lock')
    try:
        v=routine_state(d,s,role);routine_assert_no_other(engine,d)
        need(not co.unit_active(routine_unit(s,role,'replace' if resume else phase)),'ROUTINE_DATABASE_RUNTIME_PHASE_ORDER')
        if resume:
            need(v.get('phase')=='replace' and v.get('prior')=='fenced' and v['status'] in ('ready','blocked','running','interrupted-or-inactive'),'ROUTINE_DATABASE_RUNTIME_RESUME_HISTORY')
        else:
            need(v['status']==prior,'ROUTINE_DATABASE_RUNTIME_PHASE_ORDER')
            with contextlib.redirect_stdout(sys.stderr):
                status,active,ready=routine_infra_proof(d,m,cfg,pins,role,s,doc,v)
                need((status,active,ready)==(prior,False,True),'ROUTINE_DATABASE_RUNTIME_PHASE_ORDER')
        ch=renewal.Channel(sys.stdin.fileno(),sys.stdout.fileno(),time.monotonic()+3580)
        server=renewal.Server(ch,q['nonce'],renewal.diagnostics(d,'runtime-'+phase))
        probe=renewal.database_runtime_server_probe(server,cfg,doc['evidence']['retained_hosting']['active'])
        with contextlib.redirect_stdout(sys.stderr):
            # Keep the original replace journal and its prior phase intact.
            if not resume:routine_save(d,v,status='running',prior=prior,phase=phase)
            record=routine_record(d,v)
            completed=False
            try:
                record('database-runtime-peer-phase-intent',{'phase':phase})
                if resume:routine_database_infra_resume(d,m,cfg,pins,role,s,doc,v,record,probe)
                else:routine_infra_run(d,m,cfg,pins,role,s,doc,v,phase,record,probe_web=probe)
                need(v['status']==target,'ROUTINE_DATABASE_RUNTIME_PHASE_RESULT')
                completed=True
                server.finish({'phase':phase,'status':target})
            except BaseException as exc:
                error=str(exc) if isinstance(exc,RuntimeError) and re.fullmatch('[A-Z0-9_:.-]+',str(exc)) else type(exc).__name__
                # Preserve a proved terminal result if only the reply was lost.
                # Otherwise retain the exact journal; do not guess or reopen
                # public admission after an uncertain mutation.
                if not completed:routine_save(d,v,status='blocked',error=error,finished=engine.now())
                raise RuntimeError(error) from None
    finally:os.close(fd)

def routine_request(s,nonce,operation,phase=None):
    return {'operation':operation,'scope':s,'nonce':nonce,'phase':phase}


def routine_validate_request(q,s):
    need(isinstance(q,dict) and set(q)=={'operation','scope','nonce','phase'} and q['scope']==s and isinstance(q['nonce'],str) and HEX.fullmatch(q['nonce']),'ROUTINE_RPC_SCOPE')
    need((q['operation']=='routine-status' and q['phase'] is None) or (q['operation']=='routine-submit' and q['phase'] in set(ROUTINE_PHASES)|set(ROUTINE_RESTORE)) or (q['operation'] in ('routine-recovery-fence','routine-recovery-release') and isinstance(q['phase'],str) and HEX.fullmatch(q['phase'])),'ROUTINE_RPC_OPERATION')


def routine_rpc(d,m,s,operation='routine-status',phase=None):
    import coordinator_peer as peer
    result={}
    def directory_fn(scope,role,create=False):need(scope==s and role=='web','ROUTINE_RPC_ROLE');return d/'coordinator-peer',m
    def validate_response(r,scope,manifest,nonce):
        if operation in ('routine-recovery-fence','routine-recovery-release'):
            expected={'schema':1,'scope':s,'peer_host':m['HOSTS']['infra'][1],'fence_id':phase,'state':'fenced' if operation=='routine-recovery-fence' else 'released','mutation_authorized':False}
            need(r==dict(expected,nonce=nonce),'ROUTINE_RECOVERY_PEER_FENCE_RESPONSE');result.update(expected);return
        need(isinstance(r,dict) and set(r)=={'scope','nonce','status','active','phase_ready'} and r['scope']==s and r['nonce']==nonce and r['status'] in ('new','fenced','ready','opened','restored','blocked','submitted','running','interrupted-or-inactive','rolled-back','drain-aborted') and type(r['active']) is bool and type(r['phase_ready']) is bool,'ROUTINE_RPC_RESPONSE');result.update(r)
    peer.check_transport(s,directory_fn,lambda scope,nonce:routine_request(scope,nonce,operation,phase),validate_response,timeout=180,report=False)
    return result


def routine_remote_phase(d,m,s,phase,record):
    allowed,target=routine_transition(phase);before=routine_rpc(d,m,s);need(before['status'] in allowed and not before['active'],'ROUTINE_REMOTE_PHASE_ORDER')
    record('infra-phase-submit',{'phase':phase});routine_rpc(d,m,s,'routine-submit',phase)
    deadline=time.monotonic()+(1800 if phase=='replace' else 900)
    while True:
        r=routine_rpc(d,m,s)
        if r['status']==target and not r['active']:record('infra-phase-verified',{'phase':phase});return
        need((r['status'] in ROUTINE_ACTIVE or r['status']==target) and time.monotonic()<deadline,'ROUTINE_INFRA_PHASE_BLOCKED:'+phase);time.sleep(3)


def routine_shared_web_proof(c,co,a,cfg,doc,v):
    settings=a.shared_web_settings(cfg.get('runtime_policy'))
    if settings is None:return
    svc=doc['retained']['shared_web_candidate'];name=a.SHARED_WEB_NAME
    row=routine_row(c,co,{**doc,'services':[svc]},name,'candidate',v)
    need(routine_healthy(row) and row['HostConfig']['RestartPolicy']==doc['baseline'][name]['restart_policy'] and v.get('shared_web_process')=={'id':row['Id'],'started_at':row['State']['StartedAt'],'restart_count':row['RestartCount']},'ROUTINE_SHARED_WEB_FINAL_IDENTITY')
    a.verify_shared_web_runtime(row,settings)
    import catalog
    env=lambda r:dict(e.split('=',1) for e in r['Config']['Env'] if '=' in e)
    current=env(row);editor=env(c.inspect(c.D,'container',co.WEB))
    need(all(current.get(k) and current[k]==editor.get(k) for k in (*catalog.CHECKOUT_KEYS,'ZOEBUILD_V1_LIVE_REVISION_ID')) and catalog.customer_readiness(current)['stripe_webhook_configured'],'ROUTINE_SHARED_WEB_FINAL_CHECKOUT_PARITY')

def routine_shared_web_replace(d,c,co,a,new,cfg,doc,v,record,guard):
    settings=a.shared_web_settings(cfg.get('runtime_policy'))
    if settings is None:return False
    svc=doc['retained']['shared_web_candidate'];name=a.SHARED_WEB_NAME;b=doc['baseline'][name]
    need(svc['name']==name and svc['candidate_image']==settings['image'] and svc['old_container_id']==b['id'] and svc['old_image_id']==b['image_id'],'ROUTINE_SHARED_WEB_SCOPE')
    guard();row=routine_row(c,co,doc,name);need(routine_healthy(row) and row['State']['StartedAt']==b['started_at'] and row['RestartCount']==b['restart_count'] and row['HostConfig']['RestartPolicy']==b['restart_policy'],'ROUTINE_SHARED_WEB_ORIGINAL_DRIFT')
    # The public maintenance projection is created by routine_save. Its
    # sanitized contents are the only newly exposed bind; never the run dir.
    p=a.SHARED_WEB_HOST;st=p.lstat();need(p.resolve()==p and stat.S_ISDIR(st.st_mode) and st.st_uid==0 and stat.S_IMODE(st.st_mode)==0o755,'ROUTINE_SHARED_WEB_MAINTENANCE_DIRECTORY')
    plan={**doc,'services':[svc]}
    # Recheck resolved configuration before stopping the service, not only
    # inside the subsequent stopped-create operation.
    before=a.compose_json(c,co.ops.compose_command(c,svc));need(sha(canonical(before))==svc['base_config_sha256'],'ROUTINE_SHARED_WEB_CONFIG_DRIFT')
    co.ops.exact_service(c,plan,svc,'candidate');co.ops.exact_service(c,plan,svc,'rollback');guard()
    # Old immutable forward-recovery packages have the original off-only
    # activation module. Their validated settings never contain credit_funding.
    funding='live' if 'credit_funding' in settings else 'off'
    if funding=='live':
        import catalog
        env=dict(e.split('=',1) for e in row['Config']['Env'] if '=' in e)
        need(catalog.live_credit_funding_review(new['PLATFORM_SYSTEM_ID'],settings,env)==svc['credit_funding_review'],'ROUTINE_LIVE_CREDIT_REVIEW_DRIFT')
        del env
        guard()
    record('shared-web-stop-intent',{'id':row['Id'],'image_id':row['Image'],'restart_policy':b['restart_policy']})
    co.command(c.D+['update','--restart=no',row['Id']],30)
    # No forced kill and no replay on an unknown stop outcome. The existing
    # durable routine journal captures every phase and refuses unsafe rollback.
    co.command(c.D+['stop','--signal','SIGTERM','--timeout','-1',row['Id']],180)
    stopped=routine_row(c,co,doc,name);need(co.stopped(stopped) and not stopped['State'].get('OOMKilled'),'ROUTINE_SHARED_WEB_STOP_NOT_PROVED')
    record('shared-web-stopped',{'id':row['Id']});guard()
    cid=routine_overlay(d,c,co,plan,svc,'candidate',guard,record,v)
    if funding=='live':
        catalog.live_credit_catalog(new['PLATFORM_SYSTEM_ID'],settings['credit_funding']['topup_revision_id'])
        guard()
    co.command(c.D+['update','--restart=no',cid],30);co.ops.start_prepared(c,plan,svc,cid,'candidate',guard,record)
    actual=routine_row(c,co,plan,name,'candidate',v);need(routine_healthy(actual),'ROUTINE_SHARED_WEB_CANDIDATE_HEALTH');a.verify_shared_web_runtime(actual,settings)
    # Reuse exact Compose/live environment verification with the new overlay.
    verify=copy.deepcopy(new);verify['SERVICES'][name]={'id':actual['Id'],'image_id':actual['Image'],'compose_project':svc['project'],'compose_service':svc['service'],'compose_working_dir':svc['working_directory'],'compose_config_files':','.join(svc['compose_files']+[v['overlays'][name]])}
    c.configure(verify)
    try:c.checked_config(name)
    finally:c.configure(new)
    routine_policy(co,c,actual,b['restart_policy'],record);v['shared_web_process']={'id':actual['Id'],'started_at':actual['State']['StartedAt'],'restart_count':actual['RestartCount']};routine_save(d,v);guard();routine_shared_web_proof(c,co,a,cfg,doc,v)
    record('shared-web-candidate-verified',{'id':cid,'image':svc['candidate_image_id'],'credit_funding':funding,'provider_writes':False});return True


def routine_web_finish(d,m,cfg,pins,role,s,doc,v,record,new,selected,signer_selected,enrolled,targets,stopped_names,retained,gate_identity,renewal_guard):
    """Complete the ordinary Web tail after Infra has reached exact `ready`.

    This is shared by the uninterrupted transaction and the separately
    authorized post-migration forward-recovery operation. It never dispatches
    migrations or repeats the renewal owner handoff.
    """
    schema_binding=routine_schema_binding(cfg,pins)
    if schema_binding:need(not selected and not signer_selected,'ROUTINE_SCHEMA_REPLACEMENT_FORBIDDEN')
    engine,c,co,admission,a,app=routine_modules();retained_routes=doc.get('evidence',{}).get('retained_publications')
    def local_fence():
        renewal_guard()
        routine_plan_files(c,co,doc);routine_retained(c,doc,stopped_names)
        r=c.inspect(c.D,'container',co.WEB);need(not r['State']['Running'] and not r['State'].get('Restarting'),'ROUTINE_PUBLIC_NOT_FENCED')
        if enrolled or signer_selected:
            need(a.ingress_dir(),'ROUTINE_INGRESS_FENCE_LOST')
            if gate_identity is not None:need(a.ingress_probe(c,gate_identity)['drained'],'ROUTINE_INGRESS_DRAIN_LOST')
    def fence(expected='ready'):
        local_fence()
        remote=routine_rpc(d,m,s);need(remote['status']==expected and not remote['active'],'ROUTINE_LIVE_INFRA_FENCE_LOST')
    def ready():fence('ready')
    for name in targets:
        ready()
        if selected:
            svc=co.service(doc,name);cid=routine_overlay(d,c,co,doc,svc,'candidate',ready,record,v)
            # Disable auto-restart until the coordinated health checks finish.
            co.command(c.D+['update','--restart=no',cid],30)
            if name==co.AUTH:co.ops.start_prepared(c,doc,svc,cid,'candidate',ready,record)
            if signer_selected and name==co.SIGNER:
                co.ops.start_prepared(c,doc,svc,cid,'candidate',ready,record)
                gate_identity=a.ingress_identity(routine_row(c,co,doc,name,'candidate',v));need(a.ingress_probe(c,gate_identity)['drained'],'ROUTINE_INGRESS_CANDIDATE_NOT_DRAINED')
        elif name==co.AUTH:routine_start_original(c,co,doc,name,record)
    routine_start_original(c,co,doc,co.RECEIVER,record);ready()
    need(routine_workload_idle(co,doc) and routine_checkpoint(co,doc)==retained,'ROUTINE_CHECKPOINT_OR_WORKLOAD_CHANGED');record('checkpoint-preserved',retained);routine_ledger(c,co,a,new,doc,bool(cfg.get('migration_plan')))
    need(routine_healthy(routine_row(c,co,doc,co.AUTH,'candidate' if selected else 'old',v)),'ROUTINE_DEPENDENCY_HEALTH')
    renewal_guard()
    if routine_database_runtime_required(cfg):
        import renewal_coordinator as renewal
        renewal.database_runtime_web_phase(d,m,cfg,s,doc,retained_active(retained_routes),v['renewal_handoff'],'open',local_fence,record,fresh_probe=renewal_guard)
        remote=routine_rpc(d,m,s);need(remote['status']=='opened' and not remote['active'],'ROUTINE_DATABASE_RUNTIME_PHASE_RESULT')
    else:routine_remote_phase(d,m,s,'open',record)
    def opened():fence('opened')
    opened()
    if 'retained_publications' in doc.get('evidence',{}):need(routine_workload_idle(co,doc),'ROUTINE_RETAINED_BEFORE_REOPEN_DRIFT')
    if fly_policy(doc):need(routine_checkpoint(co,doc)==retained,'ROUTINE_FLY_BEFORE_REOPEN_DRIFT')
    for name in (co.WORKER,co.WEB):
        opened()
        if selected:co.ops.start_prepared(c,doc,co.service(doc,name),v['containers'][name],'candidate',opened,record)
        else:routine_start_original(c,co,doc,name,record)
    engine.health('web');routine_retained(c,doc,stopped_names);routine_ledger(c,co,a,new,doc,bool(cfg.get('migration_plan')))
    need(routine_rpc(d,m,s)['status']=='opened','ROUTINE_FINAL_INFRA_HEALTH')
    for name in (*targets,co.RECEIVER):routine_live_config(c,co,new,doc,name,'candidate' if selected and name in targets else 'old',v)
    if selected:
        for name in targets:
            row=routine_row(c,co,doc,name,'candidate',v);routine_policy(co,c,row,doc['baseline'][name]['restart_policy'],record)
    final_retained_exceptions=stopped_names
    if a.shared_web_settings(cfg.get('runtime_policy')):
        final_retained_exceptions=stopped_names+(a.SHARED_WEB_NAME,)
        def shared_guard():
            renewal_guard()
            routine_plan_files(c,co,doc);routine_retained(c,doc,final_retained_exceptions);routine_ledger(c,co,a,new,doc,bool(cfg.get('migration_plan')))
            need(routine_rpc(d,m,s)['status']=='opened','ROUTINE_SHARED_WEB_INFRA_NOT_OPEN')
            for n in (*targets,co.RECEIVER):
                need(routine_healthy(routine_row(c,co,doc,n,'candidate' if selected and n in targets else 'old',v)),'ROUTINE_SHARED_WEB_DEPENDENCY_HEALTH')
            if enrolled or signer_selected:need(a.ingress_probe(c,gate_identity)['drained'],'ROUTINE_SHARED_WEB_INGRESS_FENCE')
        need(routine_shared_web_replace(d,c,co,a,new,cfg,doc,v,record,shared_guard),'ROUTINE_SHARED_WEB_REPLACEMENT_REQUIRED');engine.health('web')
    renewal_guard()
    if retained_routes:record('renewal-retained-before-public-reopen')
    if enrolled or signer_selected:
        def reopen_guard():
            renewal_guard()
            routine_plan_files(c,co,doc);routine_retained(c,doc,final_retained_exceptions);engine.health('web');routine_shared_web_proof(c,co,a,cfg,doc,v)
            need(routine_rpc(d,m,s)['status']=='opened','ROUTINE_INGRESS_REOPEN_INFRA')
            need(a.ingress_probe(c,gate_identity)['drained'],'ROUTINE_INGRESS_REOPEN_DRAIN')
        a.ingress_open(c,gate_identity,reopen_guard,record)
    if a.shared_web_settings(cfg.get('runtime_policy')):routine_shared_web_proof(c,co,a,cfg,doc,v)
    if schema_binding:
        record('schema-preparation-completed',{'original_application_retained':True,'migration_sha256':sha(canonical(cfg['migration_plan']))})
    record('technical-health-passed',{'customer_acceptance':False,'migrations_applied':len(cfg.get('migration_plan',{}).get('pending',[])),'images_removed':False,**({'shared_web_replaced':True} if a.shared_web_settings(cfg.get('runtime_policy')) else {})});routine_save(d,v,status='passed',finished=engine.now())

def routine_worker_shutdown_js(retain_fly):
    # The running worker may already contain both supervisors even when its
    # current provider is Fly. Prove every present supervisor is drained.
    js="const fs=require('fs');const s=fs.readFileSync('scripts/zoebuild-generation-worker.cjs','utf8');if(!s.includes('SIGTERM')||!s.includes('ZOEBUILD_GENERATION_WORKER=STOPPED')||!s.includes('await worker.stop()'))process.exit(1)"
    js+=";const drain='async stop(){stopping=true;if(timer)clearTimeout(timer);await inFlight;}';const pages=s.includes('pagesOrigins');const shutdown='await projectDeletions?.stop();await flyOrigins?.stop();'+(pages?'await pagesOrigins?.stop();':'')+'await hostedPublications?.stop();await hostedGrants?.stop();await worker.stop();await db.$disconnect()';if(pages&&(!s.includes(shutdown)||!fs.readFileSync('src/lib/build/reactPreviewPagesProvision.ts','utf8').includes(drain)))process.exit(1)"
    if retain_fly:
        js+=";const f=fs.readFileSync('src/lib/build/reactPreviewFlyProvision.ts','utf8');const core=fs.readFileSync('src/lib/build/reactPreviewFlyProvisionCore.ts','utf8');if(!s.includes(shutdown)||!f.includes(drain)||!core.includes('if(c.phase===\"machine-pending\")return;'))process.exit(1)"
    return js


def routine_verify_worker_shutdown(c,co,doc):
    w=routine_row(c,co,doc,co.WORKER)
    need(w['Config'].get('Entrypoint')==['node','scripts/zoebuild-generation-worker.cjs'] and w['Config'].get('Cmd')==['--run'],'ROUTINE_WORKER_ENTRYPOINT')
    try:co.command(c.D+['exec',w['Id'],'node','-e',routine_worker_shutdown_js(fly_policy(doc))],20)
    except subprocess.SubprocessError:raise RuntimeError('ROUTINE_WORKER_SHUTDOWN_PROOF_FAILED') from None
    print('ROUTINE_WORKER_SHUTDOWN_PROOF=PASS',flush=True)


def routine_web_run(d,m,cfg,pins,role,s,doc,v,record):
    # Until the independent renewal service owns all active grants, stopping
    # the generation worker can expire public routes within seconds. Retained
    # identity snapshots alone are not proof of continued service.
    retained_routes=doc.get('evidence',{}).get('retained_publications');handoff_policy=cfg.get('runtime_policy',{}).get('hosted_renewal')
    need(not retained_routes or bool(handoff_policy),'ROUTINE_INDEPENDENT_RENEWAL_NOT_ENROLLED')
    engine,c,co,admission,a,app=routine_modules();need(bool(retained_routes)==bool(a.renewal_handoff_settings(cfg.get('runtime_policy'))),'ROUTINE_RENEWAL_RELEASE_SCOPE');new=routine_current(d,m,cfg,pins,role,s,doc);selected=doc['component_selected']
    schema_binding=routine_schema_prepared(cfg,pins,doc)
    if schema_binding:selected=False
    signer_selected=bool(a.ingress_ref(cfg.get('runtime_policy')))
    enrolled=doc.get('evidence',{}).get('ingress_enrolled',False)
    targets=(co.AUTH,co.WORKER,co.WEB)+((co.SIGNER,) if signer_selected else ());stopped_names=(co.WEB,co.WORKER,co.RECEIVER,co.AUTH)+((co.SIGNER,) if signer_selected else ())
    gate_identity=None
    renewal_guard=lambda:None
    routine_wait_fly_observation(co,doc,routine_live(m,cfg,role,doc)['idle'],'ROUTINE_WEB_BUSY');r=routine_rpc(d,m,s);need(r['status']=='new' and r['phase_ready'] and not r['active'],'ROUTINE_INFRA_BUSY')
    co.cli_preflight();routine_verify_worker_shutdown(c,co,doc)
    # Recheck the exact paired callbacks before any customer downtime.
    routine_paired_preflight(d,m,cfg,pins,role,s,doc)
    # The Web stays fenced until compatible private dependencies and Runner are healthy.
    record('maintenance-started')
    if enrolled:
        row=routine_row(c,co,doc,co.SIGNER);gate_identity=a.ingress_identity(row)
        b=doc['baseline'][co.SIGNER];need(gate_identity==(b['id'],b['image_id'],b['started_at'],b['restart_count']),'ROUTINE_INGRESS_ORIGINAL_PROCESS_DRIFT')
        need(a.ingress_probe(c,gate_identity)['status']=='open','ROUTINE_INGRESS_NOT_OPEN')
        a.ingress_close(record);a.ingress_drain(c,gate_identity,record)
    co.stop_old(new,co.WEB,record);routine_wait_idle(co,doc)
    if retained_routes:
        import renewal_coordinator as renewal
        # Runner admission is closed while the original worker and every
        # published runtime remain running. The peer reuses its original key.
        routine_remote_phase(d,m,s,'fence',record)
        def web_fence():
            routine_plan_files(c,co,doc);need(co.stopped(routine_row(c,co,doc,co.WEB)),'ROUTINE_RENEWAL_PUBLIC_FENCE')
            routine_wait_fly_observation(co,doc,routine_workload_idle(co,doc),'ROUTINE_RENEWAL_PUBLIC_FENCE')
            need(routine_healthy(routine_row(c,co,doc,co.WORKER)),'ROUTINE_RENEWAL_WORKER_NOT_RUNNING')
            if enrolled:need(a.ingress_probe(c,gate_identity)['drained'],'ROUTINE_RENEWAL_INGRESS_FENCE')
        evidence=renewal.web_handoff(d,m,cfg,s,doc,retained_active(retained_routes),web_fence,record);routine_save(d,v,renewal_handoff=evidence)
        web_fence();r=routine_rpc(d,m,s);need(r['status']=='fenced' and r['phase_ready'] and not r['active'],'ROUTINE_RENEWAL_INFRA_PROOF')
        renewal_guard=renewal.retained_web_guard(m,cfg,doc,retained_active(retained_routes),evidence,return_proof=True) if routine_database_runtime_required(cfg) else renewal.retained_web_guard(m,cfg,doc,retained_active(retained_routes),evidence);renewal_guard()
        record('renewal-retained-before-worker-stop')
    co.stop_old(new,co.WORKER,record)
    co.stop_old(new,co.RECEIVER,record);co.stop_old(new,co.AUTH,record)
    if signer_selected:
        if not enrolled:a.ingress_close(record,create=True)
        else:need(a.ingress_probe(c,gate_identity)['drained'],'ROUTINE_INGRESS_DRAIN_LOST')
        co.stop_old(new,co.SIGNER,record);gate_identity=None
        record('ingress-signer-stopped',{'first_enrollment':not enrolled})
    need(all(co.stopped(routine_row(c,co,doc,n)) for n in stopped_names) and routine_workload_idle(co,doc),'ROUTINE_WEB_NOT_FENCED')
    retained=routine_checkpoint(co,doc);routine_save(d,v,checkpoint=retained);record('checkpoint-before',retained);routine_ledger(c,co,a,new,doc)
    if not retained_routes:routine_remote_phase(d,m,s,'fence',record)
    def local_fence():
        renewal_guard()
        routine_plan_files(c,co,doc);routine_retained(c,doc,stopped_names)
        r=c.inspect(c.D,'container',co.WEB);need(not r['State']['Running'] and not r['State'].get('Restarting'),'ROUTINE_PUBLIC_NOT_FENCED')
        if enrolled or signer_selected:
            need(a.ingress_dir(),'ROUTINE_INGRESS_FENCE_LOST')
            if gate_identity is not None:need(a.ingress_probe(c,gate_identity)['drained'],'ROUTINE_INGRESS_DRAIN_LOST')
    def fence(expected='fenced'):
        local_fence()
        remote=routine_rpc(d,m,s);need(remote['status']==expected and not remote['active'],'ROUTINE_LIVE_INFRA_FENCE_LOST')
    fence();record('fresh-backup-intent');backup=engine.verify_backup('web',c.backup('web'));record('fresh-backup-verified',{'backup':backup})
    if cfg.get('migration_plan'):
        routine_apply_migrations(c,co,a,new,doc,cfg,v,backup,fence,record)
    renewal_guard()
    if routine_database_runtime_required(cfg):
        import renewal_coordinator as renewal
        renewal.database_runtime_web_phase(d,m,cfg,s,doc,retained_active(retained_routes),v['renewal_handoff'],'replace',local_fence,record,fresh_probe=renewal_guard)
        remote=routine_rpc(d,m,s);need(remote['status']=='ready' and not remote['active'],'ROUTINE_DATABASE_RUNTIME_PHASE_RESULT')
    else:routine_remote_phase(d,m,s,'replace',record)
    routine_web_finish(d,m,cfg,pins,role,s,doc,v,record,new,selected,signer_selected,enrolled,targets,stopped_names,retained,gate_identity,renewal_guard)


def routine_database_web_resume_history(v):
    need(v.get('status') in ('running','blocked','interrupted-or-inactive') and v.get('phase') in ('deploy','database-resume') and
         v.get('prior') in ('new','blocked','interrupted-or-inactive') and v.get('renewal_handoff') and isinstance(v.get('checkpoint'),dict) and
         not any(v.get(k) for k in ('containers','overlays','overlay_hashes','restored')),'ROUTINE_DATABASE_WEB_RESUME_SCOPE')
    events=v['events'];indices=[i for i,e in enumerate(events) if e['event']=='fresh-backup-verified']
    need(len(indices)==1,'ROUTINE_DATABASE_WEB_RESUME_BACKUP')
    i=indices[0];need(i>0 and events[i-1]['event']=='fresh-backup-intent' and
         sum(e['event']=='checkpoint-before' and e['details']==v['checkpoint'] for e in events[:i])==1 and
         not any(e['event'] in ('platform-migration-intent','platform-migrations-applied','start-requested','original-start-intent') for e in events[:i]),'ROUTINE_DATABASE_WEB_RESUME_HISTORY')
    backup=events[i]['details'];need(set(backup)=={'backup'} and isinstance(backup['backup'],str),'ROUTINE_DATABASE_WEB_RESUME_BACKUP')
    tail=events[i+1:]
    need(bool(tail) and tail[0]['event']=='infra-phase-submit' and tail[0]['details']=={'phase':'replace'},'ROUTINE_DATABASE_WEB_RESUME_HISTORY')
    pending=None
    for e in tail:
        need(e['details'] in ({'phase':'replace'},{'phase':'resume-replace'}),'ROUTINE_DATABASE_WEB_RESUME_HISTORY')
        if e['event']=='infra-phase-submit':pending=e['details']
        else:
            need(e['event']=='infra-phase-verified' and pending==e['details'],'ROUTINE_DATABASE_WEB_RESUME_HISTORY');pending=None
    return backup['backup']


def routine_database_web_resume_context(d,m,cfg,pins,role,s,doc,v):
    import renewal_coordinator as renewal
    need(role=='web' and routine_database_runtime_required(cfg) and routine_hosted_binding(cfg,pins),'ROUTINE_DATABASE_WEB_RESUME_SCOPE')
    backup=routine_database_web_resume_history(v)
    engine,c,co,admission,a,app=routine_modules();new=routine_current(d,m,cfg,pins,role,s,doc)
    selected=doc['component_selected'];signer_selected=bool(a.ingress_ref(cfg.get('runtime_policy')));enrolled=doc.get('evidence',{}).get('ingress_enrolled',False)
    need(selected and signer_selected and doc['evidence'].get('retained_publications'),'ROUTINE_DATABASE_WEB_RESUME_SCOPE')
    targets=(co.AUTH,co.WORKER,co.WEB,co.SIGNER);stopped=(co.WEB,co.WORKER,co.RECEIVER,co.AUTH,co.SIGNER)
    expected=retained_active(doc['evidence']['retained_publications'])
    def local_fence():
        routine_plan_files(c,co,doc);routine_retained(c,doc,stopped)
        need(all(co.stopped(routine_row(c,co,doc,n)) for n in stopped) and a.ingress_dir(),'ROUTINE_DATABASE_WEB_RESUME_FENCE')
        need(routine_workload_idle(co,doc) and routine_checkpoint(co,doc)==v['checkpoint'],'ROUTINE_DATABASE_WEB_RESUME_CHECKPOINT')
        routine_ledger(c,co,a,new,doc)
    local_fence();need(engine.verify_backup('web',backup)==backup,'ROUTINE_DATABASE_WEB_RESUME_BACKUP')
    guard=renewal.retained_web_recovery_guard(m,cfg,doc,expected,v['renewal_handoff'],return_proof=True)
    guard();local_fence()
    return new,selected,signer_selected,enrolled,targets,stopped,expected,guard,local_fence


def routine_database_web_resume(d,m,cfg,pins,role,s,doc,v,record):
    import renewal_coordinator as renewal
    new,selected,signer_selected,enrolled,targets,stopped,expected,guard,local_fence=routine_database_web_resume_context(d,m,cfg,pins,role,s,doc,v)
    remote=routine_rpc(d,m,s);need(not remote['active'],'ROUTINE_DATABASE_WEB_RESUME_REMOTE_ACTIVE')
    if remote['status']=='fenced':
        need(remote['phase_ready'],'ROUTINE_DATABASE_WEB_RESUME_REMOTE_FENCE');phase='replace'
    else:
        need(remote['status'] in ('ready','blocked','interrupted-or-inactive'),'ROUTINE_DATABASE_WEB_RESUME_REMOTE_SCOPE');phase='resume-replace'
    renewal.database_runtime_web_phase(d,m,cfg,s,doc,expected,v['renewal_handoff'],phase,local_fence,record,fresh_probe=guard)
    remote=routine_rpc(d,m,s);need(remote['status']=='ready' and remote['phase_ready'] and not remote['active'],'ROUTINE_DATABASE_RUNTIME_PHASE_RESULT')
    local_fence();guard()
    # Do not replay any original stop, migration, controller or Runner change.
    routine_web_finish(d,m,cfg,pins,role,s,doc,v,record,new,selected,signer_selected,enrolled,targets,stopped,v['checkpoint'],None,guard)


def routine_early_stop_events(v,doc):
    events=v['events']
    if doc.get('evidence',{}).get('ingress_enrolled') is True:
        b=doc['baseline']['zoebuild-web-zoebuild-ingress-signer-1']
        need(len(events)>=3 and events[1]['event']=='ingress-close-intent' and events[1]['details']=={'previously_closed':False} and events[2]['event']=='ingress-drained' and events[2]['details']=={'id':b['id']},'EARLY_STOP_INGRESS_PREFIX')
        return events[:1]+events[3:]
    return events

# This recovery intentionally accepts only the exact early-stop journal prefix
# (no checkpoint, infra dispatch, backup, replacement or public start).
def routine_early_stop_history(v,doc,names):
    need(v['status']=='blocked' and v.get('phase')=='deploy' and v.get('prior')=='new' and v.get('error')=='TimeoutExpired','EARLY_STOP_HISTORY_STATE')
    need(not any(k in v for k in ('checkpoint','containers','overlays','overlay_hashes','restored')),'EARLY_STOP_LATER_MUTATION')
    events=routine_early_stop_events(v,doc);need(len(events)==8 and events[0]['event']=='maintenance-started' and events[0]['details']=={},'EARLY_STOP_HISTORY_PREFIX')
    for i,n in enumerate(names):
        b=doc['baseline'][n];intent=events[1+2*i];need(intent['event']=='stop-intent' and intent['details']=={'name':n,'id':b['id'],'restart_policy':b['restart_policy']},'EARLY_STOP_INTENT_DRIFT')
        if i<3:
            e=events[2+2*i];x=e['details'];need(e['event']=='stopped' and set(x)=={'name','id','exit_code'} and x['name']==n and x['id']==b['id'] and type(x['exit_code']) is int,'EARLY_STOP_COMPLETION_DRIFT')
            if i==1:need(x['exit_code']==0,'EARLY_STOP_WORKER_UNCLEAN')


def routine_early_stop_rows(c,co,doc,names,v):
    rows=[]
    for i,n in enumerate(names):
        r=routine_row(c,co,doc,n);b=doc['baseline'][n];st=r['State'];policy=r['HostConfig']['RestartPolicy'];labels=r['Config']['Labels']
        need(st['StartedAt']==b['started_at'] and r['RestartCount']==b['restart_count'] and not st.get('Restarting') and not st.get('Paused') and not st.get('OOMKilled'),'EARLY_STOP_ORIGINAL_DRIFT:'+n)
        for k in ('project','service','working_dir','config_files'):
            label='com.docker.compose.'+('project.' if k in ('working_dir','config_files') else '')+k
            need(labels.get(label)==b['compose']['compose_'+k],'EARLY_STOP_COMPOSE_DRIFT:'+n)
        need(policy['Name'] in ('','no') and policy['MaximumRetryCount']==0,'EARLY_STOP_RESTART_POLICY:'+n)
        if i<3:need(co.stopped(r) and st['Status']=='exited' and st['ExitCode']==routine_early_stop_events(v,doc)[2+2*i]['details']['exit_code'],'EARLY_STOP_STOPPED_DRIFT:'+n)
        else:
            need(st['Status'] in ('running','exited') and (st['Status']=='running')==st['Running'],'EARLY_STOP_AUTHORITY_UNKNOWN')
            if not st['Running']:need(st['ExitCode']==0,'EARLY_STOP_AUTHORITY_UNCLEAN')
        rows.append({'service':n,'id':r['Id'],'state':st['Status'],'running':st['Running'],'health':st.get('Health',{}).get('Status','none'),'exit_code':st['ExitCode'],'restart_policy':policy['Name'],'finished_at':st['FinishedAt']})
    return rows


def routine_capture_early_checkpoint(d,m,cfg,pins,role,s,doc,v):
    # Called only under the existing deployment lock, with explicit rollback
    # approval. Historical 7U5 was a separate operational bridge; new bound
    # packages use the same ordinary detached rollback transaction.
    engine,c,co,admission,a,app=routine_modules()
    import coordinator_peer as peer
    names=(co.WEB,co.WORKER,co.RECEIVER,co.AUTH)
    need(role=='web' and not co.unit_active(routine_unit(s,role,'deploy')) and not co.unit_active(routine_unit(s,role,'rollback')),'EARLY_STOP_UNIT_ACTIVE')
    routine_early_stop_history(v,doc,names)
    new=routine_current(d,m,cfg,pins,role,s,doc)
    routine_plan_files(c,co,doc);routine_retained(c,doc,names);co.db_identity(new)
    remote=routine_rpc(d,m,s);need(remote['status']=='new' and not remote['active'] and remote['phase_ready'],'EARLY_STOP_INFRA_NOT_ORIGINAL_READY')
    rows=routine_early_stop_rows(c,co,doc,names,v)
    print('EARLY_STOP_ORIGINAL_SERVICES='+json.dumps(rows,sort_keys=True),flush=True)
    need(not rows[-1]['running'],'EARLY_STOP_AUTHORITY_STILL_RUNNING_NO_FORCE')
    need(routine_workload_idle(co,doc),'EARLY_STOP_WORKLOAD_BUSY');routine_ledger(c,co,a,new,doc)
    retained=routine_checkpoint(co,doc)
    need(routine_early_stop_rows(c,co,doc,names,v)==rows and routine_workload_idle(co,doc) and routine_checkpoint(co,doc)==retained,'EARLY_STOP_EVIDENCE_CHANGED')
    # Persist the archived original journal and the checkpoint/event together
    # before submission. A crash here leaves an ordinary blocked rollback
    # with a truthful post-stop fingerprint, never a fake pre-stop receipt.
    raw=(d/'routine-journal.json').read_bytes();need(json.loads(raw)==v,'EARLY_STOP_JOURNAL_DRIFT')
    digest=sha(raw);peer.install_exact(d/('routine-early-stop-'+digest+'.json'),raw)
    v['events'].append({'time':engine.now(),'event':'early-stop-recovery-checkpoint-captured','details':{'checkpoint':retained,'baseline':'post-stop','infra_status':'new','archive_sha256':digest,'original_services':rows}})
    routine_save(d,v,checkpoint=retained)
    print('ROUTINE_EVENT=early-stop-recovery-checkpoint-captured',flush=True)



def routine_recheck_early_stop(d,c,co,doc,v,remote):
    captures=[e for e in v['events'] if e['event']=='early-stop-recovery-checkpoint-captured']
    if not captures:return
    # The detached rollback has reacquired the deployment lock. Revalidate the
    # exact archived prefix and physical state before starting any container.
    need(len(captures)==1 and captures[0]==v['events'][-1],'EARLY_STOP_RESTORE_EVENT_DRIFT')
    details=captures[0]['details'];digest=details.get('archive_sha256','')
    need(isinstance(digest,str) and HEX.fullmatch(digest) and details['checkpoint']==v['checkpoint'] and details['baseline']=='post-stop' and details['infra_status']=='new','EARLY_STOP_RESTORE_PROOF')
    archive=d/('routine-early-stop-'+digest+'.json');safe(archive);raw=archive.read_bytes();need(sha(raw)==digest,'EARLY_STOP_ARCHIVE_DRIFT');original=json.loads(raw)
    names=(co.WEB,co.WORKER,co.RECEIVER,co.AUTH);routine_early_stop_history(original,doc,names)
    need(original['scope']==v['scope'] and original['role']==v['role'] and original['events']==v['events'][:-1],'EARLY_STOP_RESTORE_SCOPE')
    need(remote['status']=='new' and not remote['active'] and remote['phase_ready'],'EARLY_STOP_INFRA_NOT_ORIGINAL_READY')
    rows=routine_early_stop_rows(c,co,doc,names,original)
    need(not rows[-1]['running'] and rows==details['original_services'],'EARLY_STOP_RESTORE_ORIGINAL_DRIFT')


def routine_ingress_only_history(v,doc):
    # The only eligible recovery is a closed, original, never-replaced signer
    # with no stop, backup, migration or remote dispatch anywhere in history.
    if doc.get('evidence',{}).get('ingress_enrolled') is not True:return False
    if any(k in v for k in ('checkpoint','containers','overlays','overlay_hashes','restored')):return False
    events=v['events'];names=[e['event'] for e in events]
    if names not in (['maintenance-started','ingress-close-intent'],['maintenance-started','ingress-close-intent','ingress-drained']):return False
    if events[0]['details']!={} or events[1]['details']!={'previously_closed':False}:return False
    return len(events)==2 or events[2]['details']=={'id':doc['baseline']['zoebuild-web-zoebuild-ingress-signer-1']['id']}


def routine_ingress_only_restore(d,m,cfg,pins,role,s,doc,v,record):
    engine,c,co,admission,a,app=routine_modules()
    need(role=='web' and v['prior'] in ('blocked','interrupted-or-inactive') and routine_ingress_only_history(v,doc),'ROUTINE_INGRESS_ONLY_ROLLBACK_SCOPE')
    new=routine_current(d,m,cfg,pins,role,s,doc)
    row=routine_row(c,co,doc,co.SIGNER);identity=a.ingress_identity(row)
    def guard():
        routine_plan_files(c,co,doc);routine_retained(c,doc);engine.health('web');co.db_identity(new)
        remote=routine_rpc(d,m,s);need(remote['status']=='new' and not remote['active'],'ROUTINE_INGRESS_ONLY_REMOTE_DRIFT')
        need(a.ingress_probe(c,identity)['drained'],'ROUTINE_INGRESS_ONLY_NOT_DRAINED')
    guard();a.ingress_open(c,identity,guard,record)
    record('rollback-health-passed',{'migrations_applied':0,'images_removed':False,'customer_acceptance':False});routine_save(d,v,status='rolled-back',finished=engine.now())


def routine_recovery_peer_proof(d,m,cfg,pins,role,s,doc):
    """Fresh read-only peer observation for a terminal Web rollback.

    No phase submission, approval creation, journal rewrite or image change.
    The housekeeper invokes this with the Web deployment lock held. A direct
    invocation is diagnostic only; the result cannot authorize recovery.
    """
    engine,c,co,*_=routine_modules()
    need(role=='web','ROUTINE_RECOVERY_PEER_WEB_ONLY')
    routine_require_approval(d,s,cfg)
    routine_assert_no_other(engine,d)
    v=routine_state(d,s,role)
    need(v['status']=='rolled-back' and v.get('finished') and v['events']
         and v['events'][-1]['event']=='rollback-health-passed'
         and v['events'][-1]['details']=={'migrations_applied':0,'images_removed':False,'customer_acceptance':False},
         'ROUTINE_RECOVERY_PEER_TERMINAL')
    def inactive():
        need(not any(co.unit_active(routine_unit(s,role,phase)) for phase in ('deploy','rollback','database-resume')),
             'ROUTINE_RECOVERY_PEER_ACTIVE')
    inactive()
    # The existing forced-command endpoint validates the exact scope, fresh
    # nonce and the Runner's live proof. Open restored Runner status has
    # phase_ready=False by design; never treat it as failed readiness.
    r=routine_rpc(d,m,s)
    need(r['scope']==s and HEX.fullmatch(r['nonce']) and r['active'] is False
         and ((r['status']=='new' and r['phase_ready'] is True)
              or (r['status']=='rolled-back' and r['phase_ready'] is False)),
         'ROUTINE_RECOVERY_PEER_NOT_QUALIFIED')
    inactive();need(routine_state(d,s,role)==v,'ROUTINE_RECOVERY_PEER_JOURNAL_DRIFT')
    return {'schema':1,'scope':s,'peer_host':m['HOSTS']['infra'][1],
            'prepared_sha256':sha(canonical(doc)),'journal_sha256':sha(canonical(v)),
            'peer_status':r['status'],'peer_phase_ready':r['phase_ready'],
            'peer_active':False,'mutation_authorized':False}


def routine_transaction_entry(mode,extra=''):
    d,m,cfg,pins,role,s,doc=routine_context();engine,c,co,admission,a,app=routine_modules()
    if app.combined_peer_schema(cfg):
        import platform_peer_schema_contract as contract
        contract.web_dispatch_guard(cfg,role,mode)
    import coordinator_peer as peer,fcntl
    if mode in ('transaction-recovery-peer-fence','transaction-recovery-peer-release'):
        need(role=='web' and isinstance(extra,str) and HEX.fullmatch(extra),'ROUTINE_RECOVERY_PEER_ARGUMENTS')
        import contextlib
        with contextlib.redirect_stdout(sys.stderr):
            routine_recovery_peer_proof(d,m,cfg,pins,role,s,doc) if mode.endswith('-fence') else routine_require_approval(d,s,cfg)
            result=routine_rpc(d,m,s,'routine-recovery-fence' if mode.endswith('-fence') else 'routine-recovery-release',extra)
        print(json.dumps(result,sort_keys=True),flush=True);return
    if mode=='transaction-recovery-peer-proof':
        need(not extra,'ROUTINE_RECOVERY_PEER_ARGUMENTS')
        import contextlib
        with contextlib.redirect_stdout(sys.stderr):result=routine_recovery_peer_proof(d,m,cfg,pins,role,s,doc)
        print(json.dumps(result,sort_keys=True),flush=True);return
    if mode=='transaction-status':
        v=routine_state(d,s,role);v['systemd_active']=bool(v.get('phase') and co.unit_active(routine_unit(s,role,v['phase'])))
        if v['status'] in ROUTINE_ACTIVE and not v['systemd_active']:v['status']='interrupted-or-inactive'
        for phase in ('preflight','handoff','runtime-replace','runtime-resume-replace','runtime-open'):
            path=d/('renewal-'+phase+'-diagnostics.json')
            if path.is_file():safe(path);v.setdefault('renewal_diagnostics',{})[phase]=engine.read(path)
        print(json.dumps(v,sort_keys=True),flush=True);return
    if mode=='transaction-run':
        fd=os.open(engine.BASE/'deployment.lock',os.O_RDWR|os.O_CREAT|os.O_NOFOLLOW,0o600);fcntl.flock(fd,fcntl.LOCK_EX)
    else:fd=engine.lock(engine.BASE/'deployment.lock')
    try:
        c.host_housekeeper().engine.require_no_recovery_fences(engine.BASE)
        v=routine_state(d,s,role);routine_assert_no_other(engine,d)
        binding=routine_hosted_binding(cfg,pins)
        if binding:need(mode!='transaction-rollback','ROUTINE_HOSTED_ROLLBACK_REVIEW_REQUIRED')
        # A schema-only migration apply may be rolled back only before the
        # migration was actually applied; once applied it is additive and never
        # reverted. A blocked maintenance before migration is safe to restore.
        if routine_schema_binding(cfg,pins) and any(e['event']=='platform-migrations-applied' for e in v.get('events',[])):need(mode!='transaction-rollback','ROUTINE_SCHEMA_ROLLBACK_REVIEW_REQUIRED')
        if mode=='transaction-approve':
            if a.v154_database_activation_scope(cfg):
                need(binding and doc['component_selected'] is True,'ROUTINE_V154_BOUND_ACTIVATION_REQUIRED')
                evidence=doc['evidence']
                if role=='web':need(evidence.get('renewal_retained_web') and evidence.get('retained_publications') and evidence.get('ingress_enrolled') is True,'ROUTINE_V154_WEB_PREPARATION_REQUIRED')
                else:need(evidence.get('renewal_retained_infra') is True and 'v154_gateway_preflight' in evidence,'ROUTINE_V154_INFRA_PREPARATION_REQUIRED')
            need(not extra and v['status'] in ('new','aborted-before-maintenance'),'ROUTINE_APPROVAL_PRIOR_ATTEMPT');live=routine_live(m,cfg,role,doc)
            if role=='infra':
                need(live['maintenance_ready'],'ROUTINE_MAINTENANCE_BUSY')
                if binding:routine_hosted_plan(c,m,cfg,pins,doc,binding,live=True)
            else:routine_wait_fly_observation(co,doc,live['idle'],'ROUTINE_MAINTENANCE_BUSY')
            if role=='infra':co.cli_preflight()
            peer.install_exact(d/'routine-approval.json',canonical(routine_approval(s,cfg))+b'\n');print('ROUTINE_MAINTENANCE_APPROVED='+role,flush=True);return
        routine_require_approval(d,s,cfg)
        if mode=='transaction-rollback':
            need(not any(e['event'].startswith('renewal-') for e in v.get('events',[])),'ROUTINE_RENEWAL_ROLLBACK_REVIEW_REQUIRED')
            routine_rollback_migration_guard(v)
            need(role=='web' and not extra and v['status'] in ('blocked',*ROUTINE_ACTIVE,'interrupted-or-inactive') and v.get('phase')!='rollback' and not co.unit_active(routine_unit(s,role,v.get('phase','deploy'))),'ROUTINE_ROLLBACK_STATE')
            if v['status'] in ROUTINE_ACTIVE:routine_save(d,v,status='interrupted-or-inactive')
            ingress_only=routine_ingress_only_history(v,doc)
            if 'checkpoint' not in v and not ingress_only:routine_capture_early_checkpoint(d,m,cfg,pins,role,s,doc,v)
            need(('checkpoint' in v or ingress_only) and not any(e['event'] in ('start-requested','original-start-intent') and (e['details'].get('service') or e['details'].get('name'))==co.WEB for e in v['events']),'ROUTINE_ROLLBACK_PUBLIC_OUTCOME_REVIEW')
            print('DURABLE_ROUTINE_ROLLBACK_SUBMITTED='+routine_submit(d,s,role,'rollback',v),flush=True);return
        if mode=='transaction-resume-database':
            need(role=='web' and not extra and v['status'] in ('blocked',*ROUTINE_ACTIVE,'interrupted-or-inactive') and v.get('phase') in ('deploy','database-resume') and not co.unit_active(routine_unit(s,role,v['phase'])),'ROUTINE_DATABASE_WEB_RESUME_SCOPE')
            if v['status'] in ROUTINE_ACTIVE:routine_save(d,v,status='interrupted-or-inactive')
            routine_database_web_resume_context(d,m,cfg,pins,role,s,doc,v)
            print('DURABLE_DATABASE_RUNTIME_RESUME_SUBMITTED='+routine_submit(d,s,role,'database-resume',v),flush=True);return
        if mode=='transaction-submit':
            need(role=='web' and not extra and v['status'] in ('new','aborted-before-maintenance'),'ROUTINE_SUBMIT_STATE');routine_wait_fly_observation(co,doc,routine_live(m,cfg,role,doc)['idle'],'ROUTINE_WEB_BUSY')
            r=routine_rpc(d,m,s);need(r['status']=='new' and r['phase_ready'] and not r['active'],'ROUTINE_INFRA_BUSY')
            if v['status']=='aborted-before-maintenance':
                need(not v['events'] and not co.unit_active(routine_unit(s,role,'deploy')),'ROUTINE_ABORTED_RETRY_EVIDENCE');raw=(d/'routine-journal.json').read_bytes();peer.install_exact(d/('routine-aborted-'+sha(raw)+'.json'),raw);v={'schema':1,'scope':s,'role':role,'status':'new','events':[]}
            print('DURABLE_ROUTINE_UPDATE_SUBMITTED='+routine_submit(d,s,role,'deploy',v),flush=True);return
        need(mode=='transaction-run' and v['status']=='submitted' and v['phase']==extra,'ROUTINE_RUN_STATE');routine_save(d,v,status='running');record=routine_record(d,v)
        try:
            if role=='web':
                if extra=='rollback':
                    if routine_ingress_only_history(v,doc):routine_ingress_only_restore(d,m,cfg,pins,role,s,doc,v,record)
                    else:routine_web_restore(d,m,cfg,pins,role,s,doc,v,record)
                elif extra=='database-resume':routine_database_web_resume(d,m,cfg,pins,role,s,doc,v,record)
                else:need(extra=='deploy' and v['prior']=='new','ROUTINE_WEB_PHASE');routine_web_run(d,m,cfg,pins,role,s,doc,v,record)
            elif extra in ROUTINE_RESTORE:routine_infra_restore(d,m,cfg,pins,role,s,doc,v,extra,record)
            else:routine_infra_run(d,m,cfg,pins,role,s,doc,v,extra,record)
        except BaseException as e:
            error=str(e) if isinstance(e,RuntimeError) and re.fullmatch('[A-Z0-9_:.-]+',str(e)) else type(e).__name__;routine_save(d,v,status='aborted-before-maintenance' if role=='web' and extra=='deploy' and not v['events'] else 'blocked',error=error,finished=engine.now());raise RuntimeError(error) from None
    finally:os.close(fd)


def routine_recovery_fence_endpoint(d,m,cfg,pins,role,s,doc,q,gate):
    engine,c,co,*_=routine_modules();routine_validate_request(q,s);routine_require_approval(d,s,cfg)
    need(role=='infra' and q['operation'] in ('routine-recovery-fence','routine-recovery-release'),'ROUTINE_RECOVERY_PEER_ROLE')
    actual,host,config=gate.admission_context()
    need(actual=='infra' and host==m['HOSTS']['infra'][1] and gate.engine.BASE==engine.BASE,'ROUTINE_RECOVERY_PEER_SCOPE')
    def verify():
        need(doc['component_selected'] is False,'ROUTINE_RECOVERY_PEER_SELECTED')
        routine_assert_no_other(engine,d);v=routine_state(d,s,role)
        need(not gate.collect(engine.BASE,role,host,dict(config,mode='audit'))['execution_blocked'],'ROUTINE_RECOVERY_PEER_INDEPENDENT_OPERATION')
        status,active,ready=routine_infra_proof(d,m,cfg,pins,role,s,doc,v)
        need(status==v['status']=='new' and not active and ready is True,'ROUTINE_RECOVERY_PEER_NOT_QUALIFIED')
        need(not any(co.unit_active(routine_unit(s,role,phase)) for phase in (*ROUTINE_PHASES,*ROUTINE_RESTORE)),'ROUTINE_RECOVERY_PEER_ACTIVE')
        need(routine_state(d,s,role)==v,'ROUTINE_RECOVERY_PEER_JOURNAL_DRIFT')
    result=gate.peer_fence_transition(engine.BASE,host,s,q['phase'],'fence' if q['operation']=='routine-recovery-fence' else 'release',verify)
    return dict(result,nonce=q['nonce'])


def routine_transaction_endpoint(d,m,cfg,pins,role,s,doc,q):
    engine,c,co,*_=routine_modules();routine_validate_request(q,s);routine_require_approval(d,s,cfg);need(role=='infra','ROUTINE_RPC_ROLE')
    # The caller already holds the existing host deployment lock for this
    # endpoint, except read-only status during an active detached job.
    v=routine_state(d,s,role)
    if q['operation']=='routine-submit':
        c.host_housekeeper().engine.require_no_recovery_fences(engine.BASE)
        routine_assert_no_other(engine,d);phase=q['phase'];need(not routine_hosted_binding(cfg,pins) or phase in ROUTINE_PHASES,'ROUTINE_HOSTED_ROLLBACK_REVIEW_REQUIRED');allowed,_=routine_transition(phase);need(v['status'] in allowed,'ROUTINE_RPC_PHASE_ORDER')
        need(not routine_database_runtime_required(cfg) or phase=='fence','ROUTINE_DATABASE_RUNTIME_PEER_REQUIRED')
        status,active,ready=routine_infra_proof(d,m,cfg,pins,role,s,doc,v);need(status==v['status'] and not active and (ready or phase=='restore' and status=='opened'),'ROUTINE_RPC_PHASE_NOT_READY')
        routine_submit(d,s,role,phase,v)
        return {'scope':s,'nonce':q['nonce'],'status':'submitted','active':True,'phase_ready':False}
    status,active,ready=routine_infra_proof(d,m,cfg,pins,role,s,doc,v);return {'scope':s,'nonce':q['nonce'],'status':status,'active':active,'phase_ready':ready}

# Explicit rollback of a verified pre-publication failure. Once public traffic
# could have reached the candidate, rollback needs a fresh staged release with
# compatibility evidence. Unknown remote mutation outcomes stay fenced.
ROUTINE_RESTORE={'restore':(('fenced','ready','opened'),'restored'),'restore-open':(('restored',),'rolled-back')}


def routine_transition(phase):
    if phase in ROUTINE_PHASES:
        prior,target=ROUTINE_PHASES[phase];return (prior,),target
    need(phase in ROUTINE_RESTORE,'ROUTINE_PHASE');return ROUTINE_RESTORE[phase]


def routine_infra_restore(d,m,cfg,pins,role,s,doc,v,phase,record):
    engine,c,co,admission,a,app=routine_modules();new=routine_current(d,m,cfg,pins,role,s,doc);svc=co.service(doc,co.RUNNER);selected=doc['component_selected']
    allowed,target=routine_transition(phase);need(v['prior'] in allowed,'ROUTINE_RESTORE_PHASE')
    def unchanged():routine_plan_files(c,co,doc);routine_retained(c,doc,(co.RUNNER,));routine_executor(c,co,a,new,doc)
    def closed():unchanged();need(not admission.check_dir(admission.HOST),'ROUTINE_RESTORE_GATE')
    if phase=='restore':
        # Validate the actual prior terminal phase again, not just the journal.
        prior=dict(v,status=v['prior'],phase=None);routine_infra_proof(d,m,cfg,pins,role,s,doc,prior)
        name=co.RUNNER;old=not selected or v['prior']=='fenced';row=routine_row(c,co,doc,name,'old' if old else 'candidate',v)
        if v['prior']=='opened':
            need(admission.old_snapshot(c,row,True),'ROUTINE_RESTORE_RUNNER_BUSY');unchanged()
            admission.change_gate(c,dict(svc,candidate_image_id=row['Image']),row['Id'],False,unchanged,record)
        closed()
        if selected and not old:
            def drain_guard():
                closed();r=routine_row(c,co,doc,name,'candidate',v);need(admission.old_snapshot(c,r,False),'ROUTINE_RESTORE_DRAIN_LOST')
            drain_guard();current=copy.deepcopy(new);current['SERVICES'][name].update(id=row['Id'],image_id=row['Image']);co.stop_old(current,name,record,drain_guard)
            cid=routine_overlay(d,c,co,doc,svc,'rollback',closed,record,v);v['restored_mode']='rollback';routine_save(d,v)
            co.command(c.D+['update','--restart=no',cid],30);co.ops.start_prepared(c,doc,svc,cid,'rollback',closed,record)
        else:
            v['restored_mode']='old';routine_save(d,v)
            if selected:
                if v['prior']=='fenced' and defer_renewal_runner_stop(cfg,doc):deferred_runner_identity(row,doc,name)
                else:routine_start_original(c,co,doc,name,record)
        closed();row=routine_row(c,co,doc,name,v['restored_mode'],v);admission.probe(c,dict(svc,candidate_image_id=row['Image']),row['Id'],False)
        if cfg.get('hosting_plan'):
            import hosting_upgrade as hosting
            settings=cfg['hosting_plan'];details=doc['evidence']['hosting_plan'];bundle=app.HERE/'hosting.tar.gz'
            if v['prior'] in ('ready','opened'):hosting.restore_admitted_only(c,m,details,d,bundle,settings,closed,record)
            else:hosting.controller_proof(c,m,details,bundle,settings,False,True)
    else:
        closed();row=routine_row(c,co,doc,co.RUNNER,v['restored_mode'],v);need(routine_healthy(row),'ROUTINE_RESTORE_RUNNER_HEALTH')
        a.verify_retained_renderer(c,cfg.get('runtime_policy'),row)
        admission.change_gate(c,dict(svc,candidate_image_id=row['Image']),row['Id'],True,closed,record)
        routine_policy(co,c,row,doc['baseline'][co.RUNNER]['restart_policy'],record)
    routine_save(d,v,status=target,finished=engine.now());routine_infra_proof(d,m,cfg,pins,role,s,doc,v)


def routine_web_restore(d,m,cfg,pins,role,s,doc,v,record):
    routine_rollback_migration_guard(v)
    engine,c,co,admission,a,app=routine_modules();new=routine_current(d,m,cfg,pins,role,s,doc);selected=doc['component_selected'];signer_selected=bool(a.ingress_ref(cfg.get('runtime_policy')));enrolled=doc.get('evidence',{}).get('ingress_enrolled',False);targets=(co.AUTH,co.WORKER,co.WEB)+((co.SIGNER,) if signer_selected else ());stopped_names=(co.WEB,co.WORKER,co.RECEIVER,co.AUTH)+((co.SIGNER,) if signer_selected else ())
    need(v['prior'] in ('blocked','interrupted-or-inactive') and 'checkpoint' in v and not any(e['event'] in ('start-requested','original-start-intent') and (e['details'].get('service') or e['details'].get('name'))==co.WEB for e in v['events']),'ROUTINE_RESTORE_PUBLIC_OUTCOME_REVIEW')
    def current(name):
        return routine_row(c,co,doc,name,'candidate' if name in v.get('containers',{}) else 'old',v)
    def public_fence():
        routine_plan_files(c,co,doc);routine_retained(c,doc,stopped_names);need(co.stopped(current(co.WEB)),'ROUTINE_RESTORE_PUBLIC_NOT_FENCED')
        if enrolled or signer_selected and any(e['event']=='ingress-close-intent' for e in v['events']):need(a.ingress_dir(),'ROUTINE_RESTORE_INGRESS_NOT_FENCED')
        if enrolled and not signer_selected:need(a.ingress_probe(c,a.ingress_identity(current(co.SIGNER)))['drained'],'ROUTINE_RESTORE_INGRESS_DRAIN_LOST')
    public_fence();need(routine_workload_idle(co,doc) and routine_checkpoint(co,doc)==v['checkpoint'],'ROUTINE_RESTORE_CHECKPOINT_OR_WORKLOAD_CHANGED');routine_ledger(c,co,a,new,doc)
    remote=routine_rpc(d,m,s);need(remote['status'] in ('new','fenced','ready','opened','drain-aborted') and not remote['active'],'ROUTINE_RESTORE_REMOTE_OUTCOME_REVIEW')
    routine_recheck_early_stop(d,c,co,doc,v,remote)
    # Every current service must be an exact journaled candidate or the
    # original container. Unknown creates/restarts cannot be guessed.
    for name in stopped_names:
        row=current(name);need(co.stopped(row) or routine_healthy(row),'ROUTINE_RESTORE_UNKNOWN_SERVICE_STATE:'+name)
    record('rollback-reconciliation-passed',{'remote_status':remote['status']})
    for name in (co.WORKER,co.RECEIVER,co.AUTH)+((co.SIGNER,) if signer_selected else ()):
        row=current(name)
        if row['State']['Running']:
            current_manifest=copy.deepcopy(new);current_manifest['SERVICES'][name].update(id=row['Id'],image_id=row['Image']);co.stop_old(current_manifest,name,record)
    need(routine_workload_idle(co,doc) and routine_checkpoint(co,doc)==v['checkpoint'],'ROUTINE_RESTORE_DRAIN_CHANGED')
    original_remote=remote['status'] in ('new','drain-aborted')
    if not original_remote:routine_remote_phase(d,m,s,'restore',record)
    def fence():
        public_fence();r=routine_rpc(d,m,s);need(r['status']==(remote['status'] if original_remote else 'restored') and not r['active'],'ROUTINE_RESTORE_REMOTE_FENCE')
    for name in targets:
        fence();row=current(name)
        if name in v.get('containers',{}):
            svc=co.service(doc,name);cid=routine_overlay(d,c,co,doc,svc,'rollback',fence,record,v)
            v.setdefault('restored',[]).append(name);routine_save(d,v);co.command(c.D+['update','--restart=no',cid],30)
        else:need(co.stopped(row),'ROUTINE_RESTORE_ORIGINAL_NOT_STOPPED')
    # Public identity is now an explicitly reconciled rollback container.
    def restored_row(name):return routine_row(c,co,doc,name,'rollback' if name in v.get('restored',[]) else 'old',v)
    def restored_fence(expected):
        routine_plan_files(c,co,doc);routine_retained(c,doc,stopped_names);need(co.stopped(restored_row(co.WEB)),'ROUTINE_RESTORE_PUBLIC_NOT_FENCED');r=routine_rpc(d,m,s);need(r['status']==expected and not r['active'],'ROUTINE_RESTORE_REMOTE_FENCE')
        if enrolled:need(a.ingress_dir(),'ROUTINE_RESTORE_INGRESS_NOT_FENCED')
    expected=remote['status'] if original_remote else 'restored'
    def start(name,guard):
        guard()
        if name in v.get('restored',[]):
            row=restored_row(name);co.ops.start_prepared(c,doc,co.service(doc,name),row['Id'],'rollback',guard,record);routine_policy(co,c,row,doc['baseline'][name]['restart_policy'],record)
        else:routine_start_original(c,co,doc,name,record)
    start(co.AUTH,lambda:restored_fence(expected));routine_start_original(c,co,doc,co.RECEIVER,record)
    if signer_selected:start(co.SIGNER,lambda:restored_fence(expected))
    if enrolled:need(a.ingress_probe(c,a.ingress_identity(restored_row(co.SIGNER)))['drained'],'ROUTINE_RESTORE_INGRESS_NOT_DRAINED')
    need(routine_workload_idle(co,doc) and routine_checkpoint(co,doc)==v['checkpoint'],'ROUTINE_RESTORE_CHECKPOINT_CHANGED');routine_ledger(c,co,a,new,doc)
    if expected=='restored':routine_remote_phase(d,m,s,'restore-open',record);expected='rolled-back'
    start(co.WORKER,lambda:restored_fence(expected));start(co.WEB,lambda:restored_fence(expected))
    engine.health('web');routine_retained(c,doc,stopped_names);routine_ledger(c,co,a,new,doc);need(routine_rpc(d,m,s)['status']==expected,'ROUTINE_RESTORE_FINAL_INFRA')
    for name in (*targets,co.RECEIVER):routine_live_config(c,co,new,doc,name,'rollback' if name in v.get('restored',[]) else 'old',v)
    if enrolled:
        identity=a.ingress_identity(restored_row(co.SIGNER))
        def reopen_guard():
            routine_plan_files(c,co,doc);routine_retained(c,doc,stopped_names);engine.health('web');need(routine_rpc(d,m,s)['status']==expected,'ROUTINE_RESTORE_INGRESS_INFRA')
        a.ingress_open(c,identity,reopen_guard,record)
    if signer_selected and not enrolled:need(not a.ingress_enrolled(restored_row(co.SIGNER)),'ROUTINE_RESTORE_LEGACY_SIGNER_DRIFT')
    record('rollback-health-passed',{'migrations_applied':0,'images_removed':False,'customer_acceptance':False});routine_save(d,v,status='rolled-back',finished=engine.now())

def routine_early_stop_selftest():
    import contextlib,io
    from unittest.mock import patch
    import deploy as engine,checks as c,cutover_coordinator as co,activation as a,coordinator_peer as peer
    names=(co.WEB,co.WORKER,co.RECEIVER,co.AUTH);policy={'Name':'unless-stopped','MaximumRetryCount':0};scope={'run_id':'a'*64}
    compose={k:'fixture-'+k for k in ('compose_project','compose_service','compose_working_dir','compose_config_files')}
    baseline={n:{'id':str(i+1)*64,'image_id':'sha256:'+'a'*64,'started_at':'start','restart_count':0,'restart_policy':policy,'compose':compose} for i,n in enumerate(names)};doc={'baseline':baseline}
    events=[{'event':'maintenance-started','details':{}}];rows={}
    for i,n in enumerate(names):
        b=baseline[n];events.append({'event':'stop-intent','details':{'name':n,'id':b['id'],'restart_policy':policy}})
        if i<3:events.append({'event':'stopped','details':{'name':n,'id':b['id'],'exit_code':0}})
        labels={'com.docker.compose.'+('project.' if k in ('working_dir','config_files') else '')+k:compose['compose_'+k] for k in ('project','service','working_dir','config_files')}
        rows[n]={'Id':b['id'],'Image':b['image_id'],'State':{'StartedAt':'start','FinishedAt':'finish','Status':'exited','Running':False,'ExitCode':0,'OOMKilled':False,'Paused':False,'Restarting':False},'RestartCount':0,'HostConfig':{'RestartPolicy':{'Name':'no','MaximumRetryCount':0}},'Config':{'Labels':labels}}
    original={'schema':1,'role':'web','scope':scope,'status':'blocked','phase':'deploy','prior':'new','error':'TimeoutExpired','events':events}
    def run(change=None,expect=None):
        v=copy.deepcopy(original);rs=copy.deepcopy(rows);dc=copy.deepcopy(doc);remote={'status':'new','active':False,'phase_ready':True};cp={'count':3,'fingerprint':'b'*32};workloads={k:3 if k=='checkpoints' else 0 for k in COUNTS};active=False
        if change:change(v,rs,dc,remote,workloads)
        def row(c,co,doc,n):
            r=rs[n];need(r['Id']==dc['baseline'][n]['id'] and r['Image']==dc['baseline'][n]['image_id'],'FIXTURE_ID_DRIFT');return copy.deepcopy(r)
        with tempfile.TemporaryDirectory() as td,contextlib.ExitStack() as stack:
            d=P(td).resolve();engine.atomic(d/'routine-journal.json',v);before=(d/'routine-journal.json').read_bytes()
            stack.enter_context(patch.object(engine,'BASE',d));stack.enter_context(patch.object(co,'unit_active',return_value=False));stack.enter_context(patch.object(co,'db_identity'));stack.enter_context(patch.object(co,'workloads',return_value=workloads));stack.enter_context(patch.object(peer,'install_exact',side_effect=lambda path,raw:path.write_bytes(raw)))
            for k,value in {'safe':lambda *_:None,'routine_context':lambda:(d,{}, {},{},'web',scope,dc),'routine_require_approval':lambda *_:None,'routine_current':lambda *_:{},'routine_plan_files':lambda *_:None,'routine_retained':lambda *_:None,'routine_rpc':lambda *_:remote,'routine_row':row,'routine_ledger':lambda *_:None,'checkpoint':lambda _:cp}.items():stack.enter_context(patch(__name__+'.'+k,value))
            submit=stack.enter_context(patch(__name__+'.routine_submit',return_value='fixture'))
            with contextlib.redirect_stdout(io.StringIO()):
                try:routine_transaction_entry('transaction-rollback')
                except RuntimeError as e:
                    need(expect is not None and str(e).startswith(expect),'EARLY_STOP_WRONG_REJECTION:'+str(e));need(not submit.called and not list(d.glob('routine-early-stop-*')) and (d/'routine-journal.json').read_bytes()==before,'EARLY_STOP_MUTATED_BEFORE_PROOF');return
            need(expect is None and submit.call_count==1 and submit.call_args.args[3]=='rollback','EARLY_STOP_TEST_SUBMIT')
            saved=engine.read(d/'routine-journal.json');need(saved['checkpoint']==cp and saved['events'][-1]['event']=='early-stop-recovery-checkpoint-captured' and saved['status']=='blocked' and saved['phase']=='deploy','EARLY_STOP_TEST_CHECKPOINT')
            archives=list(d.glob('routine-early-stop-*'));need(len(archives)==1 and archives[0].read_bytes()==before,'EARLY_STOP_TEST_ARCHIVE')
            # Simulate the detached job's second observation under its lock.
            routine_recheck_early_stop(d,c,co,dc,saved,remote)
            rs[co.AUTH]['State']['FinishedAt']='changed'
            try:routine_recheck_early_stop(d,c,co,dc,saved,remote)
            except RuntimeError as e:need(str(e)=='EARLY_STOP_RESTORE_ORIGINAL_DRIFT','EARLY_STOP_RECHECK_WRONG_ERROR')
            else:raise AssertionError('EARLY_STOP_RECHECK_ACCEPTED_DRIFT')
            rs[co.AUTH]['State']['FinishedAt']='finish';archives[0].write_bytes(b'changed')
            try:routine_recheck_early_stop(d,c,co,dc,saved,remote)
            except RuntimeError as e:need(str(e)=='EARLY_STOP_ARCHIVE_DRIFT','EARLY_STOP_RECHECK_WRONG_ERROR')
            else:raise AssertionError('EARLY_STOP_RECHECK_ACCEPTED_ARCHIVE_DRIFT')
    run()
    gated=copy.deepcopy(doc);gated['evidence']={'ingress_enrolled':True};gated['baseline'][co.SIGNER]={'id':'signer-fixture'}
    prefix=[events[0],{'event':'ingress-close-intent','details':{'previously_closed':False}},{'event':'ingress-drained','details':{'id':'signer-fixture'}}]
    assert routine_ingress_only_history({'events':prefix},gated)
    assert not routine_ingress_only_history({'events':prefix+[events[1]]},gated)
    assert not routine_ingress_only_history({'events':prefix,'checkpoint':{}},gated)
    assert not routine_ingress_only_history({'events':prefix},doc)
    routine_early_stop_history(dict(original,events=prefix+events[1:]),gated,names)
    try:routine_early_stop_history(original,gated,names)
    except RuntimeError:pass
    else:raise AssertionError('EARLY_STOP_ACCEPTED_MISSING_GATE_HISTORY')
    print('INGRESS_RECOVERY_HISTORY_SELF_TEST=PASS (legacy prefix retained, exact gated prefix and drain-only scope, mixed history denied)')
    run(lambda v,r,d,p,w:v.update(containers={}), 'EARLY_STOP_LATER_MUTATION')
    run(lambda v,r,d,p,w:v['events'].append({'event':'infra-phase-submit','details':{}}),'EARLY_STOP_HISTORY_PREFIX')
    run(lambda v,r,d,p,w:v['events'][7]['details'].update(id='f'*64),'EARLY_STOP_INTENT_DRIFT')
    run(lambda v,r,d,p,w:p.update(status='fenced'),'EARLY_STOP_INFRA_NOT_ORIGINAL_READY')
    run(lambda v,r,d,p,w:r[co.AUTH]['State'].update(Running=True,Status='running'),'EARLY_STOP_AUTHORITY_STILL_RUNNING_NO_FORCE')
    run(lambda v,r,d,p,w:r[co.AUTH]['State'].update(ExitCode=1),'EARLY_STOP_AUTHORITY_UNCLEAN')
    run(lambda v,r,d,p,w:r[co.WORKER]['State'].update(ExitCode=1),'EARLY_STOP_STOPPED_DRIFT')
    run(lambda v,r,d,p,w:r[co.AUTH]['HostConfig']['RestartPolicy'].update(Name='always'),'EARLY_STOP_RESTART_POLICY')
    run(lambda v,r,d,p,w:r[co.AUTH]['State'].update(StartedAt='new'),'EARLY_STOP_ORIGINAL_DRIFT')
    run(lambda v,r,d,p,w:r[co.AUTH].update(Id='e'*64),'FIXTURE_ID_DRIFT')
    run(lambda v,r,d,p,w:r[co.AUTH]['Config']['Labels'].update({'com.docker.compose.service':'wrong'}),'EARLY_STOP_COMPOSE_DRIFT')
    run(lambda v,r,d,p,w:w.update(running_runs=1),'EARLY_STOP_WORKLOAD_BUSY')
    print('EARLY_STOP_RECOVERY_SELF_TEST=PASS (normal rollback dispatcher, exact original identity, archived journal, post-stop fingerprint, 12 admission and 2 detached recheck denials; mocked host)')


def shared_web_transaction_selftest():
    from unittest.mock import patch
    import contextlib,types
    import activation as a,cutover_coordinator as co,checks as c,catalog
    settings={'image':'ghcr.io/jhector1/zoeskoul-web@sha256:'+'a'*64,'catalog_revision':'b'*64,'credit_product_id':'prod_fixture123'}
    cfg={'runtime_policy':{'ingress_signer_image':'ghcr.io/jhector1/zoeskoul-zoebuild-ingress-signer@sha256:'+'c'*64,'shared_web':settings}}
    name=a.SHARED_WEB_NAME;policy={'Name':'unless-stopped','MaximumRetryCount':0};original={'Id':'old','Image':'old-image','State':{'Running':True,'StartedAt':'fixture','Health':{'Status':'healthy'}},'RestartCount':0,'HostConfig':{'RestartPolicy':policy}}
    before={'services':{'web':{'image':'old'}}};svc={'name':name,'candidate_image':settings['image'],'old_container_id':'old','old_image_id':'old-image','candidate_image_id':'new-image','project':'web','service':'web','working_directory':'/fixture','compose_files':['/fixture/compose.yml'],'base_config_sha256':sha(canonical(before))}
    doc={'retained':{'shared_web_candidate':svc},'baseline':{name:{'id':'old','image_id':'old-image','started_at':'fixture','restart_count':0,'restart_policy':policy}}}
    def run(failure=None,live=False):
        calls=[];row=copy.deepcopy(original);row['Config']={'Env':[]};v={};new={'SERVICES':{},'PLATFORM_SYSTEM_ID':'123'};record=lambda key,details:calls.append(('record',key))
        selected_cfg=copy.deepcopy(cfg);selected_doc=copy.deepcopy(doc)
        review={'revision_id':'12345678-1234-4123-8123-123456789abc','pack_count':1,'stripe_live_prices_verified':True}
        if live:
            selected_cfg['runtime_policy']['shared_web']['credit_funding']={'mode':'live','topup_revision_id':review['revision_id']}
            selected_doc['retained']['shared_web_candidate']['credit_funding_review']=review
        def guard():calls.append(('guard',None))
        def command(args,timeout):
            calls.append(('command',args[len(c.D)]))
            if args[len(c.D)]=='stop':
                if failure=='stop':raise subprocess.TimeoutExpired('fixture',1)
                row['State']['Running']=False;row['HostConfig']['RestartPolicy']={'Name':'no','MaximumRetryCount':0}
        def create(d,c,co,plan,s,mode,fence,rec,state):
            fence();assert not row['State']['Running'];calls.append(('create',mode));row.update(Id='new',Image='new-image');state['overlays']={name:'/fixture/candidate.json'};return 'new'
        def start(c,plan,s,cid,mode,fence,rec):
            fence();calls.append(('start',cid));row['State']['Running']=True
            if failure=='start':raise RuntimeError('FIXTURE_START')
        with tempfile.TemporaryDirectory() as tmp,contextlib.ExitStack() as stack:
            # macOS TMPDIR can begin with /var, a symlink to /private/var.
            # Resolve the fixture root, not the production mount validation.
            d=P(tmp).resolve();mount=d/'public';mount.mkdir(mode=0o755);mount.chmod(0o755)
            if failure=='directory':
                alias=d/'alias';alias.symlink_to(mount,target_is_directory=True);mount=alias
            # Local tests need not run as root; retain actual file type and mode.
            original_lstat=P.lstat
            def ls(path):
                st=original_lstat(path)
                return types.SimpleNamespace(st_mode=st.st_mode,st_uid=0) if path==mount else st
            stack.enter_context(patch.object(a,'SHARED_WEB_HOST',mount));stack.enter_context(patch.object(P,'lstat',ls))
            for obj,key,value in ((a,'compose_json',lambda *args: {'wrong':True} if failure=='drift' else before),(co.ops,'compose_command',lambda *x:[]),(co.ops,'exact_service',lambda *x:None),(co,'command',command),(co.ops,'start_prepared',start),(a,'verify_shared_web_runtime',lambda *x:None),(c,'configure',lambda *x:None),(c,'checked_config',lambda *x:None)):
                stack.enter_context(patch.object(obj,key,value))
            for key,value in {'routine_row':lambda *x:row,'routine_overlay':create,'routine_policy':lambda *x:calls.append(('policy',None)),'routine_shared_web_proof':lambda *x:calls.append(('proof',None)),'routine_save':lambda *x:None}.items():stack.enter_context(patch(__name__+'.'+key,value))
            def review_live(*args):
                calls.append(('credit','review'));return {**review,'pack_count':2} if failure=='credit-review' else review
            def check_head(*args):
                calls.append(('credit','head'))
                if failure=='credit-head':raise RuntimeError('LIVE_CREDIT_CATALOG_HEAD_DRIFT')
                return {}
            stack.enter_context(patch.object(catalog,'live_credit_funding_review',side_effect=review_live));stack.enter_context(patch.object(catalog,'live_credit_catalog',side_effect=check_head))
            if failure:
                try:routine_shared_web_replace(d,c,co,a,new,selected_cfg,selected_doc,v,record,guard)
                except (RuntimeError,subprocess.TimeoutExpired) as exc:
                    if failure=='stop':assert isinstance(exc,subprocess.TimeoutExpired)
                    else:assert isinstance(exc,RuntimeError) and str(exc)=={'directory':'ROUTINE_SHARED_WEB_MAINTENANCE_DIRECTORY','drift':'ROUTINE_SHARED_WEB_CONFIG_DRIFT','start':'FIXTURE_START','credit-review':'ROUTINE_LIVE_CREDIT_REVIEW_DRIFT','credit-head':'LIVE_CREDIT_CATALOG_HEAD_DRIFT'}[failure],str(exc)
                else:raise AssertionError('SHARED_WEB_FAILURE_ACCEPTED')
                assert ('record','shared-web-candidate-verified') not in calls
                if failure in ('directory','drift','credit-review'):assert not any(x[0]=='command' for x in calls)
                elif failure=='credit-head':assert not any(x[0]=='start' for x in calls)
                elif failure=='stop':assert not any(x[0]=='create' for x in calls)
                else:assert not any(x[0]=='policy' for x in calls)
            else:
                assert routine_shared_web_replace(d,c,co,a,new,selected_cfg,selected_doc,v,record,guard)
                assert calls.index(('record','shared-web-stop-intent'))<calls.index(('command','stop'))<calls.index(('create','candidate'))<calls.index(('start','new'))<calls.index(('policy',None))<calls.index(('proof',None))<calls.index(('record','shared-web-candidate-verified'))
                if live:assert calls.index(('credit','review'))<calls.index(('command','stop'))<calls.index(('credit','head'))<calls.index(('start','new'))
                else:assert not any(x[0]=='credit' for x in calls)
    for failure in (None,'directory','drift','stop','start'):run(failure)
    run(live=True);run('credit-review',live=True);run('credit-head',live=True)
    print('SHARED_WEB_REPLACEMENT_SELF_TEST=PASS (off/live replacement, symlink, config drift, uncertain stop, candidate start failure, price proof drift and head drift; mocked host operations)')


def routine_transaction_selftest():
    import contextlib,io,types
    from unittest.mock import patch
    import deploy as engine,checks as c,cutover_coordinator as co,runner_admission as admission,activation as a,application_update as app
    def reject(fn):
        try:fn()
        except (RuntimeError,ValueError,KeyError):return
        raise AssertionError('expected routine transaction rejection')
    scope={'run_id':'a'*64};nonce='b'*64
    for phase in (*ROUTINE_PHASES,*ROUTINE_RESTORE):routine_validate_request(routine_request(scope,nonce,'routine-submit',phase),scope)
    for q in (routine_request(scope,nonce,'execute','fence'),routine_request(scope,nonce,'routine-submit','shell'),routine_request(scope,nonce,'routine-status','open'),routine_request({},nonce,'routine-status')):reject(lambda:routine_validate_request(q,scope))
    with tempfile.TemporaryDirectory() as tmp,contextlib.ExitStack() as stack:
        d=P(tmp).resolve();stack.enter_context(patch(__name__+'.safe'));v=routine_state(d,scope,'web');assert v['status']=='new';routine_save(d,v,status='submitted');r=routine_record(d,v);r('test-intent',{'phase':'fixture'});assert routine_state(d,scope,'web')['events'][0]['event']=='test-intent'
        stack.enter_context(patch(__name__+'.safe'));stack.enter_context(patch(__name__+'.routine_context',return_value=(d,{}, {},{},'web',scope,{})))
        assert routine_approval(scope)['migration_authorized'] is False
        reject(lambda:routine_require_approval(d,scope))
        engine.atomic(d/'routine-approval.json',routine_approval(scope));routine_require_approval(d,scope)
        engine.atomic(d/'routine-approval.json',dict(routine_approval(scope),migration_authorized=True));reject(lambda:routine_require_approval(d,scope))
        with patch.object(co,'unit_active',return_value=False),patch.object(co,'command',side_effect=RuntimeError('FIXTURE_SUBMISSION')):reject(lambda:routine_submit(d,scope,'web','deploy',v));assert routine_state(d,scope,'web')['status']=='blocked'
    shared_web_transaction_selftest()
    # Web transaction uses real sequence logic and durable JSON journals;
    # Docker, PostgreSQL, SSH and backup operations are replaced by fixtures.
    def simulate(selected,fail=None,migrating=False,enrolled=False,signer_selected=False,shared=False,renewal_selected=False,schema_only=False):
        cfg={'migration_plan':{'pending':[{}]}} if migrating else {}
        if signer_selected:cfg['runtime_policy']={'ingress_signer_image':'ghcr.io/jhector1/zoeskoul-zoebuild-ingress-signer@sha256:'+'c'*64}
        if renewal_selected:cfg.setdefault('runtime_policy',{})['hosted_renewal']={'fixture':True}
        if shared:cfg['runtime_policy']['shared_web']={'image':'ghcr.io/jhector1/zoeskoul-web@sha256:'+'d'*64,'catalog_revision':'e'*64,'credit_product_id':'prod_fixture123'}
        with tempfile.TemporaryDirectory() as tmp,contextlib.ExitStack() as stack:
            d=P(tmp).resolve();v={'schema':1,'scope':scope,'role':'web','status':'running','events':[]};record=routine_record(d,v);names=(co.AUTH,co.WORKER,co.WEB,co.RECEIVER)+((co.SIGNER,) if enrolled or signer_selected else ());calls=[];remote={'status':'new','active':False,'phase_ready':True};rows={}
            for n in names:rows[n]={'Id':'old-'+n,'Image':'old','State':{'Running':True,'Health':{'Status':'healthy'}},'HostConfig':{'RestartPolicy':{'Name':'unless-stopped','MaximumRetryCount':0}},'Config':{'Entrypoint':['node','scripts/zoebuild-generation-worker.cjs'],'Cmd':['--run']}}
            doc={'component_selected':selected,'services':[{'name':n} for n in (co.AUTH,co.WORKER,co.WEB)+((co.SIGNER,) if signer_selected else ())],'baseline':{n:{'restart_policy':rows[n]['HostConfig']['RestartPolicy'],'id':rows[n]['Id'],'image_id':rows[n]['Image'],'started_at':'fixture','restart_count':0} for n in names},'evidence':{'ingress_enrolled':enrolled}}
            if renewal_selected:
                import renewal_coordinator as renewal
                doc['evidence']['retained_publications']={'project':{'identity':{'fixture':True}}}
                stack.enter_context(patch.object(a,'renewal_handoff_settings',return_value={'fixture':True}))
                stack.enter_context(patch(__name__+'.routine_workload_idle',return_value=True))
                def preflight(*args):
                    assert remote['status']=='new' and rows[co.WORKER]['State']['Running'] and rows[co.WEB]['State']['Running']
                    calls.append(('renewal','preflight'))
                    if fail=='renewal-preflight':raise RuntimeError('FIXTURE_RENEWAL_PREFLIGHT')
                stack.enter_context(patch(__name__+'.routine_paired_preflight',side_effect=preflight))
                def handoff(d,m,cfg,scope,doc,expected,fence,record):
                    fence();assert remote['status']=='fenced' and rows[co.WORKER]['State']['Running'] and not rows[co.WEB]['State']['Running'];calls.append(('renewal','handoff'));record('renewal-handoff-requested')
                    if fail=='handoff':raise RuntimeError('FIXTURE_RENEWAL_FAILURE')
                    return {'owner':'independent'}
                stack.enter_context(patch.object(renewal,'web_handoff',side_effect=handoff))
                def active_guard(*args):
                    def check():
                        running=rows[co.WORKER]['State']['Running'];calls.append(('renewal-proof','worker-running' if running else 'worker-stopped'))
                        if fail=='renewal-lost' and not running:raise RuntimeError('FIXTURE_RENEWAL_LOST')
                    check();return check
                stack.enter_context(patch.object(renewal,'retained_web_guard',side_effect=active_guard))
            if schema_only:
                assert selected and migrating and enrolled and renewal_selected and not signer_selected and not shared
                stack.enter_context(patch(__name__+'.routine_schema_prepared',return_value={'phase':'schema-only'}))
                stack.enter_context(patch(__name__+'.routine_schema_binding',return_value={'phase':'schema-only'}))
            gate={'closed':False};gate_id=lambda row:(row['Id'],row['Image'],'fixture',0)
            def close(rec,**kw):gate['closed']=True;calls.append(('gate','close'));rec('ingress-close-intent',{'previously_closed':False})
            def probe(*args):return {'status':'closed' if gate['closed'] else 'open','drained':gate['closed'],'uncertain':False,'inFlight':0}
            def drain(c,identity,rec):
                calls.append(('gate','drain'))
                if fail=='ingress-drain':raise RuntimeError('INGRESS_DRAIN_UNCERTAIN')
                assert gate['closed'];rec('ingress-drained',{'id':identity[0]})
            def open_gate(c,identity,guard,rec):
                guard();assert rows[co.WEB]['State']['Running'] and rows[co.WORKER]['State']['Running'];calls.append(('gate','open'));gate['closed']=False
            for k,value in {'ingress_identity':gate_id,'ingress_probe':probe,'ingress_close':close,'ingress_drain':drain,'ingress_open':open_gate,'ingress_dir':lambda:gate['closed']}.items():stack.enter_context(patch.object(a,k,value))
            def stop(m,n,rec):calls.append(('stop',n));rows[n]['State']['Running']=False;rows[n]['HostConfig']['RestartPolicy']={'Name':'no','MaximumRetryCount':0};rec('stopped',{'name':n})
            def create(d,c,co,doc,svc,mode,fence,rec,state):
                fence();n=svc['name'];calls.append(('create',n));assert not rows[n]['State']['Running'];rows[n]['Id']='new-'+n;state.setdefault('containers',{})[n]=rows[n]['Id'];return rows[n]['Id']
            def start(c,doc,svc,cid,mode,guard,rec,**kw):
                guard();n=svc['name'];calls.append(('start',n));rec('start-requested',{'service':n});assert not rows[n]['State']['Running']
                if fail=='worker' and n==co.WORKER:raise RuntimeError('FIXTURE_WORKER_HEALTH')
                rows[n]['State']['Running']=True
            def start_original(c,co,doc,n,rec):calls.append(('start-original',n));rows[n]['State']['Running']=True;return rows[n]['Id']
            def remote_phase(d,m,s,phase,rec):calls.append(('remote',phase));remote['status']=ROUTINE_PHASES[phase][1]
            def cp(co):return {'count':2,'fingerprint':'1'*32 if fail!='checkpoint' or remote['status']=='new' else '2'*32}
            def migrate(c,co,a,new,doc,cfg,v,backup,fence,rec):
                assert remote['status']=='fenced' and all(not r['State']['Running'] for n,r in rows.items() if n!=co.SIGNER or signer_selected)
                fence();calls.append(('migration','dispatch'));rec('platform-migration-intent')
                if fail=='migration':raise RuntimeError('FIXTURE_MIGRATION_FAILURE')
                rec('platform-migrations-applied')
            stack.enter_context(patch(__name__+'.routine_apply_migrations',side_effect=migrate))
            if shared:
                def replace_shared(*args):
                    args[-1]();assert remote['status']=='opened' and gate['closed'] and rows[co.WORKER]['State']['Running'];calls.append(('shared','replace'));return True
                stack.enter_context(patch(__name__+'.routine_shared_web_replace',side_effect=replace_shared));stack.enter_context(patch(__name__+'.routine_shared_web_proof'))
            for obj,name,value in ((co,'command',lambda *x:None),(co,'cli_preflight',lambda:None),(co,'stop_old',stop),(co,'workloads',lambda:{k:(2 if k=='checkpoints' else 0) for k in COUNTS}),(co.ops,'start_prepared',start),(c,'inspect',lambda d,k,n:rows[n]),(c,'backup',lambda r:'fixture'),(engine,'verify_backup',lambda *x:'fixture'),(engine,'health',lambda r:None)):
                stack.enter_context(patch.object(obj,name,value))
            for n,value in {'routine_current':lambda *x:{},'routine_live':lambda *x:{'idle':fail!='busy'},'routine_rpc':lambda *x:dict(remote),'routine_row':lambda c,co,doc,n,*x:rows[n],'routine_retained':lambda *x:None,'routine_live_config':lambda *x:None,'routine_plan_files':lambda *x:None,'routine_ledger':lambda *x:None,'routine_policy':lambda *x:None,'routine_overlay':create,'routine_remote_phase':remote_phase,'routine_start_original':start_original,'checkpoint':cp}.items():stack.enter_context(patch(__name__+'.'+n,value))
            stack.enter_context(contextlib.redirect_stdout(io.StringIO()))
            if fail:
                reject(lambda:routine_web_run(d,{},cfg,{},'web',scope,doc,v,record))
                if fail=='busy':assert not calls
                elif fail=='renewal-preflight':assert rows[co.WEB]['State']['Running'] and rows[co.WORKER]['State']['Running'] and not gate['closed'] and calls==[('renewal','preflight')] and not v['events']
                elif fail=='ingress-drain':assert rows[co.WEB]['State']['Running'] and gate['closed'] and calls==[('gate','close'),('gate','drain')]
                else:assert not rows[co.WEB]['State']['Running'] and not any(x==('start',co.WEB) for x in calls)
                if fail in ('checkpoint','migration'):assert ('remote','open') not in calls
                if fail=='migration':assert ('remote','replace') not in calls;reject(lambda:routine_rollback_migration_guard(v))
                if fail=='renewal-lost':assert not rows[co.WORKER]['State']['Running'] and ('migration','dispatch') not in calls and ('remote','replace') not in calls
                if fail=='handoff':assert rows[co.WORKER]['State']['Running'] and ('stop',co.WORKER) not in calls and ('migration','dispatch') not in calls and ('remote','replace') not in calls
            else:
                routine_web_run(d,{},cfg,{},'web',scope,doc,v,record);assert v['status']=='passed';assert [x[1] for x in calls if x[0]=='stop']==[co.WEB,co.WORKER,co.RECEIVER,co.AUTH]+([co.SIGNER] if signer_selected else []);assert [x[1] for x in calls if x[0]=='remote']==['fence','replace','open'];assert [x for x in calls if x[0]!='renewal-proof'][-1][1]==('open' if enrolled or signer_selected else co.WEB)
                if enrolled:assert calls.index(('gate','drain'))<calls.index(('stop',co.WEB))
                if signer_selected and not enrolled:assert calls.index(('stop',co.WEB))<calls.index(('gate','close'))
                if signer_selected:assert calls.index(('stop',co.SIGNER))<calls.index(('create',co.SIGNER))<calls.index(('start',co.SIGNER))<calls.index(('gate','open'))
                assert len([x for x in calls if x[0]=='create'])==((3 if selected and not schema_only else 0)+int(signer_selected))
                if schema_only:assert [e['event'] for e in v['events']][-2:]==['schema-preparation-completed','technical-health-passed'] and all(rows[n]['Id']=='old-'+n for n in names)
                assert calls.index(('remote','open'))<calls.index(('start' if selected and not schema_only else 'start-original',co.WORKER))
                if migrating:assert calls.index(('remote','fence'))<calls.index(('migration','dispatch'))<calls.index(('remote','replace'))
                if shared:assert calls.index(('start',co.WEB))<calls.index(('shared','replace'))<calls.index(('gate','open'))
                if renewal_selected:assert calls.index(('renewal','preflight'))<calls.index(('stop',co.WEB))<calls.index(('remote','fence'))<calls.index(('renewal','handoff'))<calls.index(('stop',co.WORKER))<calls.index(('renewal-proof','worker-stopped'))<calls.index(('migration','dispatch'))
    # A retained customer selection must be denied before even loading host modules.
    with patch(__name__+'.routine_modules',side_effect=AssertionError('HOST_ACCESS_BEFORE_RENEWAL_GATE')):
        reject(lambda:routine_web_run(None,{}, {},{},'web',{}, {'evidence':{'retained_publications':{'project_fixture':{}}}}, {},lambda *x:None))
    simulate(True);simulate(False);simulate(True,'busy');simulate(True,'checkpoint');simulate(True,'worker');simulate(True,migrating=True);simulate(True,'migration',True)
    simulate(True,migrating=True,signer_selected=True,shared=True);simulate(True,enrolled=True);simulate(True,signer_selected=True);simulate(True,enrolled=True,signer_selected=True);simulate(True,'ingress-drain',enrolled=True);simulate(True,'worker',enrolled=True)
    simulate(True,'renewal-preflight',migrating=True,enrolled=True,renewal_selected=True);simulate(True,migrating=True,renewal_selected=True);simulate(True,'handoff',migrating=True,renewal_selected=True);simulate(True,'renewal-lost',migrating=True,renewal_selected=True)
    simulate(True,migrating=True,enrolled=True,renewal_selected=True,schema_only=True)
    print('ROUTINE_SCHEMA_ONLY_SELF_TEST=PASS (migration under fence, retained application and signer, no candidate starts; mocked hosts)')
    print('ROUTINE_RENEWAL_ORDER_SELF_TEST=PASS (handoff before worker stop, retained proof after shutdown, failed handoff or lost coverage denies migration; mocked hosts)')
    print('ROUTINE_INGRESS_SEQUENCE_SELF_TEST=PASS (first enrollment, retained gate, selected gate, drain failure and worker failure; mocked host operations)')
    # Rollback is never admitted from a successful update, active detached job,
    # or a public-start intent. Test the actual host dispatcher.
    with tempfile.TemporaryDirectory() as tmp,contextlib.ExitStack() as stack:
        d=P(tmp).resolve();stack.enter_context(patch.object(engine,'BASE',d));stack.enter_context(patch(__name__+'.safe'));stack.enter_context(patch(__name__+'.routine_context',return_value=(d,{}, {},{},'web',scope,{})));stack.enter_context(patch(__name__+'.routine_require_approval'));stack.enter_context(patch.object(co,'unit_active',return_value=False));submit=stack.enter_context(patch(__name__+'.routine_submit',return_value='fixture'))
        for status,events in [('passed',[]),('blocked',[{'event':'start-requested','details':{'service':co.WEB}}]),('blocked',[{'event':'platform-migration-intent','details':{}}])]:
            routine_save(d,{'schema':1,'scope':scope,'role':'web','status':status,'events':events,'phase':'deploy','checkpoint':{'count':2}});reject(lambda:routine_transaction_entry('transaction-rollback'));assert not submit.called
        routine_save(d,{'schema':1,'scope':scope,'role':'web','status':'blocked','events':[],'phase':'deploy','checkpoint':{'count':2}});routine_transaction_entry('transaction-rollback');assert submit.call_args.args[3]=='rollback'
    print('ROUTINE_UPDATE_TRANSACTION_SELF_TEST=PASS (journal, authorization, phase protocol, selected/retained Web sequence, busy and health/checkpoint denials, rollback admission; mocked operations)')


def routine_migration_selftest():
    from unittest.mock import patch
    import contextlib,types
    import application_update as app,activation as a,rehearsal as rehearsal,migration_authority as authority
    def reject(fn):
        try:fn()
        except (RuntimeError,TypeError,ValueError,KeyError):return
        raise AssertionError('expected migration rejection')
    old={'20260101000000_baseline':'a'*64};name='20260102000000_add_file';new=dict(old,**{name:'b'*64})
    plan={'schema':1,'baseline_revision':'a'*40,'release':'b'*40,'baseline_inventory_sha256':sha(canonical(old)),'candidate_inventory_sha256':sha(canonical(new)),'pending':[{'name':name,'sha256':'b'*64}],'added_columns':{'Asset':['name']},'created_tables':['Folder'],'reference_tables':['Project']}
    ref='ghcr.io/jhector1/zoeskoul-zoebuild@sha256:'+'c'*64;cfg=app.stage_arguments(plan['release'],ref,None,plan)
    assert app.validate_migration_inventories(plan,old,new)==plan['pending'] and app.pending_names(cfg)==[name]
    for bad in (dict(plan,release='c'*40),dict(plan,pending=[]),dict(plan,pending=plan['pending']*2),dict(plan,added_columns={'Asset':['x;drop']}),dict(plan,created_tables=['Asset']),dict(plan,extra=True)):
        reject(lambda:app.stage_arguments(plan['release'],ref,None,bad))
    reject(lambda:app.validate_migration_inventories(plan,old,dict(new,**{name:'d'*64})))
    reject(lambda:app.validate_migration_inventories(plan,{},new))
    reject(lambda:app.stage_arguments(plan['release'],ref,'ghcr.io/jhector1/zoeskoul-runner@sha256:'+'d'*64,plan))
    assert routine_approval({},cfg)['migration_authorized'] and not routine_approval({})['migration_authorized']
    roles=['zoeskoul_app'];sql=authority.routine_sql(plan,roles)
    assert 'pg_default_acl' in sql and 'public."Asset"' in sql and 'public."Folder"' in sql and 'guard_replace_authority' not in sql
    reject(lambda:authority.routine_sql(plan,["bad';drop"]))
    assert app.runtime_database_roles({'x':({'Config':{'Env':['DATABASE_URL=postgresql://zoeskoul_app:never-output@db/zoeskoul']}},[],{})},[{'name':'x'}])==roles
    rows=[{'name':n,'sha':h,'state':'applied'} for n,h in old.items()];allrows=rows+[{'name':name,'sha':'b'*64,'state':'applied'}]
    doc={'evidence':{'migration_manifest_sha256':sha(canonical(new)),'ledger':{'applied':1,'pending':plan['pending']},'runtime_database_roles':roles,'migration_rehearsal':{}},'retained':{}}
    m={'IMAGES':{'app':ref}};co=types.SimpleNamespace(db_identity=lambda *x:None,rehearsal=rehearsal,admin=lambda _:json.dumps(rows));c=types.SimpleNamespace()
    with patch.object(a,'migration_inventory',return_value=new):
        routine_ledger(c,co,a,m,doc);reject(lambda:routine_ledger(c,co,a,m,doc,True));co.admin=lambda _:json.dumps(allrows);routine_ledger(c,co,a,m,doc,True);reject(lambda:routine_ledger(c,co,a,m,doc))
    # The real migration dispatch path: the fence, exact prepared proof and
    # pre/post ledger must precede service replacement. Failed, unknown and
    # completed migration intents never dispatch again or allow blind rollback.
    for fault in (None,'authority','prisma','postcondition','prior-intent'):
        events=[];v={'events':[]};calls=[];state={'applied':False}
        if fault=='prior-intent':v['events']=[{'event':'platform-migration-intent'}]
        def record(n,d=None):events.append(n);v['events'].append({'event':n,'details':d or {}})
        def credential(*args):
            if fault=='authority':raise RuntimeError('fixture authority')
            return b'fixture-secret'
        def run(cmd,**kw):
            assert events==['platform-migration-intent'] and kw['input']==b'fixture-secret\n' and kw['stdout']==subprocess.DEVNULL and kw['stderr']==subprocess.DEVNULL
            calls.append('prisma');state['applied']=fault!='prisma';return types.SimpleNamespace(returncode=1 if fault=='prisma' else 0)
        def query(q):return 'unchanged'
        def ledger(c,co,a,m,doc,applied=False):assert state['applied'] is applied
        def post(*args):
            if fault=='postcondition':raise RuntimeError('fixture postcondition')
        co=types.SimpleNamespace(engine=types.SimpleNamespace(verify_backup=lambda *x:'backup'),rehearsal=rehearsal,routine_migration_authority=credential,admin=query,ops=types.SimpleNamespace(migration_command=lambda *x:['fixture-prisma']),stopped=lambda _:True,workloads=lambda:{k:0 for k in COUNTS},WEB='web',WORKER='worker',AUTH='auth',RECEIVER='receiver')
        with contextlib.ExitStack() as stack:
            for obj,n,value in ((rehearsal,'verify_routine_rehearsal',lambda *x:None),(rehearsal,'routine_postconditions',post),(rehearsal,'routine_runtime_privileges',lambda *x:None),(subprocess,'run',run)):
                stack.enter_context(patch.object(obj,n,value))
            stack.enter_context(patch(__name__+'.routine_row',return_value={}));stack.enter_context(patch(__name__+'.routine_ledger',side_effect=ledger))
            invoke=lambda:routine_apply_migrations(c,co,a,m,doc,cfg,v,'backup',lambda:None,record)
            if fault:reject(invoke)
            else:invoke();assert events==['platform-migration-intent','platform-migrations-applied']
            assert len(calls)==(0 if fault in ('authority','prior-intent') else 1)
            if fault!='authority':reject(lambda:routine_rollback_migration_guard(v));reject(invoke)
    paired_names=['renewal-paired-acl-intent','renewal-paired-acl-committed','renewal-paired-environment-installed','renewal-paired-projection-proved','renewal-paired-standby-proved','renewal-handoff-proved']
    paired={'events':[{'event':e} for e in paired_names],'renewal_handoff':{'owner':'independent'}}
    routine_migration_dispatch_guard(paired);reject(lambda:routine_rollback_migration_guard(paired))
    for bad in ({**paired,'events':paired['events'][:-1]},{**paired,'events':list(reversed(paired['events']))},{**paired,'events':paired['events']+[paired['events'][0]]},{**paired,'renewal_handoff':{'owner':'worker'}}):reject(lambda:routine_migration_dispatch_guard(bad))
    print('ROUTINE_PAIRED_ACL_MIGRATION_ORDER_SELF_TEST=PASS (proved handoff permits first migration, unknown ACL blocks, rollback denied)')
    print('ROUTINE_PLATFORM_MIGRATION_SELF_TEST=PASS (plan and inventory pins, restricted roles, pre/post ledger, dispatch/failure/no-replay and rollback denial; mocked host operations)')


def routine_infra_transaction_selftest():
    import contextlib,io
    from unittest.mock import patch
    import deploy as engine,checks as c,cutover_coordinator as co,runner_admission as admission,activation as a,application_update as app
    scope={'run_id':'a'*64};name=co.RUNNER;real_infra_proof=routine_infra_proof
    for selected,failure,hosted in ((True,None,False),(False,None,False),(True,'timeout',False),(True,'unknown',False),(False,None,True),(False,'hosting-drift',True),(False,None,'gateway'),(False,'gateway-drain','gateway'),(True,None,'renewal'),(True,'missing-handoff','renewal'),(True,'rollback-fenced','renewal'),(True,None,'preview-budget'),(True,'headroom','preview-budget')):
        with tempfile.TemporaryDirectory() as tmp,contextlib.ExitStack() as stack:
            d=P(tmp).resolve();v={'schema':1,'scope':scope,'role':'infra','status':'running','events':[]};record=routine_record(d,v)
            row={'Id':'original','Image':'old','State':{'Running':True,'StartedAt':'fixed','Health':{'Status':'healthy'}},'HostConfig':{'RestartPolicy':{'Name':'unless-stopped','MaximumRetryCount':0}}};gate={'open':True};calls=[]
            doc={'component_selected':selected,'services':[{'name':name}],'baseline':{name:{'restart_policy':row['HostConfig']['RestartPolicy']}}}
            def drain(c,row_for,assert_idle,rec,**kw):
                assert gate['open'] and row['State']['Running'];kw['preview_guard'](row,True);gate['open']=False;calls.append('fence')
                if failure=='timeout':raise admission.PreviewDrainTimeout('RUNNER_PREVIEW_DRAIN_TIMEOUT')
                if failure=='unknown':raise RuntimeError('ROUTINE_PREVIEW_INVENTORY_DRIFT')
                assert_idle();return lambda:need(not gate['open'],'TEST_GATE_OPEN')
            def stop(m,n,rec,guard):guard();assert n==name;row['State']['Running']=False;row['HostConfig']['RestartPolicy']={'Name':'no','MaximumRetryCount':0};calls.append('stop')
            def create(d,c,co,doc,svc,mode,fence,rec,v):
                fence();assert not row['State']['Running'];row['Id']=mode;row['Image']=mode;v.setdefault('containers',{})[name]=mode;calls.append('create-'+mode);return row['Id']
            def start(c,doc,svc,cid,mode,fence,rec,**kw):fence();assert row['Id']==cid;row['State']['Running']=True;calls.append('start-'+mode)
            def change(c,svc,cid,opened,guard,rec):guard();assert row['Id']==cid;gate['open']=opened;calls.append('open' if opened else 'close')
            def orig(c,co,doc,n,rec):assert row['Id']=='original';row['State']['Running']=True;calls.append('start-original')
            def status(*args):
                state=args[-1]['status'];need(state in ('fenced','ready','opened','restored','rolled-back'),'FIXTURE_PHASE');return state,False,not gate['open']
            for obj,key,value in ((co,'stop_old',stop),(co,'command',lambda *x:None),(co.ops,'start_prepared',start),(admission,'drain_old',drain),(admission,'change_gate',change),(admission,'check_dir',lambda p:gate['open']),(admission,'old_snapshot',lambda *x:True),(admission,'probe',lambda *x:None)):
                stack.enter_context(patch.object(obj,key,value))
            for key,value in {'routine_current':lambda *x:{'SERVICES':{name:{}}},'routine_live':lambda *x:{'idle':True,'maintenance_ready':True,'admission_open':True},'routine_preview_inventory':lambda *x:{'inventory':{},'idle':True},'routine_row':lambda *x:row,'routine_plan_files':lambda *x:None,'routine_retained':lambda *x:None,'routine_executor':lambda *x:None,'routine_overlay':create,'routine_infra_proof':status,'routine_policy':lambda *x:None,'routine_start_original':orig}.items():stack.enter_context(patch(__name__+'.'+key,value))
            cfg={};manifest={}
            if hosted=='preview-budget':
                cfg={'runtime_policy':{'preview_budget':a.PREVIEW_TRIAL_BUDGET}}
                row['Config']={'Env':['RUNNER_EXECUTION_POOL=zoebuild','RUNNER_BUILD_MEMORY_LIMIT_MB=1024','RUNNER_PREVIEW_INSTALL_MEMORY_LIMIT_MB=1024','RUNNER_MAX_CONCURRENT_GLOBAL=3','RUNNER_MAX_CONCURRENT_PER_ACTOR=2']+[k+'='+val for k,val in a.preview_budget_environment(cfg['runtime_policy']).items()]}
                real_headroom=a.check_preview_budget_headroom
                stack.enter_context(patch.object(a,'check_preview_budget_headroom',side_effect=lambda p:real_headroom(p,'MemAvailable: '+('4000000' if failure else '5585920')+' kB',4)))
                v['prior']='new';routine_infra_run(d,manifest,cfg,{},'infra',scope,doc,v,'fence',record);v['prior']='fenced';routine_infra_run(d,manifest,cfg,{},'infra',scope,doc,v,'replace',record);v['prior']='ready'
                try:routine_infra_run(d,manifest,cfg,{},'infra',scope,doc,v,'open',record)
                except RuntimeError as e:assert failure=='headroom' and str(e)=='UPDATE_PREVIEW_BUDGET_HEADROOM_REQUIRED' and not gate['open'] and calls==['fence','stop','create-candidate','start-candidate'];continue
                assert not failure and gate['open'] and calls==['fence','stop','create-candidate','start-candidate','open'];continue
            if hosted is True:
                import hosting_upgrade as hosting,coordinator_peer as peer
                settings={'bundle_sha256':'b'*64};details={'fixture':'hosting-plan'};cfg={'hosting_plan':settings};doc['evidence']={'hosting_plan':details}
                bundle=d/'code';bundle.mkdir();(bundle/'hosting.tar.gz').write_bytes(b'fixture')
                stack.enter_context(patch.object(app,'HERE',bundle));stack.enter_context(patch.object(peer,'install_exact',side_effect=lambda path,data:path.write_bytes(data)))
                def switch(c,m,h,run_dir,fence,rec):
                    fence();assert m['BUNDLE_SHA']==settings['bundle_sha256'] and h==details and (d/'hosting.tar.gz').read_bytes()==b'fixture';calls.append('hosting-switch')
                def restore(c,m,h,run_dir,bundle,settings,fence,rec):
                    fence();assert h==details;calls.append('hosting-restore')
                stack.enter_context(patch.object(hosting,'prepare_admitted_plan',return_value={} if failure=='hosting-drift' else details))
                stack.enter_context(patch.object(hosting,'switch_admitted_only',side_effect=switch));stack.enter_context(patch.object(hosting,'restore_admitted_only',side_effect=restore));stack.enter_context(patch.object(hosting,'controller_proof'))
            if hosted=='renewal':
                cfg={'runtime_policy':{'hosted_renewal':{'paired_domains':True}}};doc['evidence']={'renewal_retained_infra':True};doc['baseline'][name].update(started_at='fixed',restart_count=0);row['RestartCount']=0
                v['prior']='new';routine_infra_run(d,manifest,cfg,{},'infra',scope,doc,v,'fence',record);v['prior']='fenced'
                assert row['State']['Running'] and not gate['open'] and calls==['fence']
                with patch(__name__+'.routine_live_config'),patch.object(co,'unit_active',return_value=False):
                    assert real_infra_proof(d,manifest,cfg,{},'infra',scope,doc,dict(v,phase=None))==('fenced',False,True)
                    row['RestartCount']=1
                    try:real_infra_proof(d,manifest,cfg,{},'infra',scope,doc,dict(v,phase=None))
                    except RuntimeError as e:assert str(e)=='ROUTINE_DEFERRED_RUNNER_IDENTITY'
                    else:raise AssertionError('restarted deferred Runner accepted')
                    row['RestartCount']=0
                if failure=='missing-handoff':
                    try:routine_infra_run(d,manifest,cfg,{},'infra',scope,doc,v,'replace',record)
                    except RuntimeError as e:assert str(e)=='ROUTINE_COMBINED_RENEWAL_PROOF_REQUIRED' and calls==['fence'];continue
                    raise AssertionError('unproved renewal accepted')
                if failure=='rollback-fenced':
                    routine_infra_restore(d,manifest,cfg,{},'infra',scope,doc,v,'restore',record);v['prior']='restored';routine_infra_restore(d,manifest,cfg,{},'infra',scope,doc,v,'restore-open',record)
                    assert calls==['fence','open'] and gate['open'] and row['State']['Running'];continue
                v['renewal_handoff']={'phase':'independent-proved','retained_existing':True,'owner':{'owner':'independent'}}
                routine_infra_run(d,manifest,cfg,{},'infra',scope,doc,v,'replace',record);v['prior']='ready';routine_infra_run(d,manifest,cfg,{},'infra',scope,doc,v,'open',record)
                assert calls==['fence','stop','create-candidate','start-candidate','open'] and gate['open'];continue
            if hosted=='gateway':
                import renewal_coordinator as renewal
                from types import SimpleNamespace as NS
                doc['evidence']={'gateway_transition_preflight':{'fixture':True},'retained_hosting':{'fixture':True},'rootless_uid':123}
                initial={'phase':'independent-proved'};updated={**initial,'gateway':{'schema':1}}
                stack.enter_context(patch.object(a,'rootless',return_value=(NS(pw_uid=123),[])));stack.enter_context(patch.object(c,'snapshot',return_value={}))
                stack.enter_context(patch(__name__+'.routine_retained_hosting'))
                def gateway_switch(c,new,doc,receipt,run_dir,fence,rec):
                    assert receipt==initial;fence();calls.append('gateway-switch')
                    if failure:raise RuntimeError('GATEWAY_DRAIN_TIMEOUT_REVIEW')
                    return updated
                stack.enter_context(patch.object(renewal,'upgrade_gateway',side_effect=gateway_switch))
                v['prior']='new';routine_infra_run(d,manifest,cfg,{},'infra',scope,doc,v,'fence',record);v['prior']='fenced';v['renewal_handoff']=initial
                if failure:
                    try:routine_infra_run(d,manifest,cfg,{},'infra',scope,doc,v,'replace',record)
                    except RuntimeError as e:assert str(e)=='GATEWAY_DRAIN_TIMEOUT_REVIEW' and not gate['open'] and calls==['fence','gateway-switch'] and v['renewal_handoff']==initial;continue
                    raise AssertionError('gateway drain failure accepted')
                routine_infra_run(d,manifest,cfg,{},'infra',scope,doc,v,'replace',record);assert v['renewal_handoff']==updated;v['prior']='ready'
                routine_infra_run(d,manifest,cfg,{},'infra',scope,doc,v,'open',record);assert gate['open'] and calls==['fence','gateway-switch','open'];continue
            stack.enter_context(contextlib.redirect_stdout(io.StringIO()))
            if failure=='hosting-drift':
                v['prior']='new';routine_infra_run(d,manifest,cfg,{},'infra',scope,doc,v,'fence',record);v['prior']='fenced'
                try:routine_infra_run(d,manifest,cfg,{},'infra',scope,doc,v,'replace',record)
                except RuntimeError as e:assert str(e)=='ROUTINE_HOSTING_PLAN_DRIFT' and not gate['open'] and calls==['fence'];continue
                raise AssertionError('hosting drift accepted')
            if failure:
                v['prior']='new'
                try:routine_infra_run(d,{}, {},{},'infra',scope,doc,v,'fence',record)
                except RuntimeError:
                    assert failure=='unknown' and not gate['open'] and calls==['fence'];continue
                assert failure=='timeout' and v['status']=='drain-aborted' and gate['open'] and calls==['fence','open'] and row['Id']=='original';continue
            for phase in ('fence','replace','open'):
                v['prior']=routine_transition(phase)[0][0];routine_infra_run(d,manifest,cfg,{},'infra',scope,doc,v,phase,record);assert v['status']==routine_transition(phase)[1]
            assert gate['open'] and row['State']['Running'];assert calls==(['fence','stop','create-candidate','start-candidate','open'] if selected else ['fence','hosting-switch','open'] if hosted else ['fence','open'])
            for phase in ('restore','restore-open'):
                v['prior']=v['status'];routine_infra_restore(d,manifest,cfg,{},'infra',scope,doc,v,phase,record);assert v['status']==routine_transition(phase)[1]
            assert gate['open'] and row['State']['Running'];assert calls[-5:]==['close','stop','create-rollback','start-rollback','open'] if selected else calls[-3:]==['close','hosting-restore','open'] if hosted else calls[-2:]==['close','open']
    print('ROUTINE_PREVIEW_BUDGET_OPEN_SELF_TEST=PASS (reviewed budget, fresh headroom denial retains fence; mocked hosts)')
    print('ROUTINE_COMBINED_RETAINED_RENEWAL_SELF_TEST=PASS (drain before proof, stop after proof, absent proof denied, fenced rollback without restart; mocked hosts)')
    print('ROUTINE_GATEWAY_TRANSACTION_SELF_TEST=PASS (retained Runner, exact handoff receipt, gateway cutover before open, drain failure retains fence; mocked hosts)')
    print('ROUTINE_HOSTING_TRANSACTION_SELF_TEST=PASS (retained Runner, admission-only controller switch, exact plan drift, explicit rollback ordering; mocked host operations)')
    print('ROUTINE_INFRA_TRANSACTION_SELF_TEST=PASS (selected and retained Runner fence, replace, open and verified rollback sequence; mocked operations)')


def routine_web_rollback_selftest():
    import contextlib,io
    from unittest.mock import patch
    import deploy as engine,checks as c,cutover_coordinator as co,runner_admission as admission,activation as a,application_update as app
    scope={'run_id':'a'*64};targets=(co.AUTH,co.WORKER,co.WEB);names=(*targets,co.RECEIVER)
    for failure in (None,'checkpoint','unknown','remote','drain-timeout'):
        with tempfile.TemporaryDirectory() as tmp,contextlib.ExitStack() as stack:
            d=P(tmp).resolve();cp={'count':2,'fingerprint':'a'*32};v={'schema':1,'scope':scope,'role':'web','status':'running','prior':'blocked','events':[],'checkpoint':cp,'containers':{n:'candidate-'+n for n in targets}};record=routine_record(d,v);calls=[];rows={}
            remote={'status':'drain-aborted' if failure=='drain-timeout' else 'ready' if failure!='remote' else 'blocked','active':False,'phase_ready':True}
            if failure=='drain-timeout':v['containers']={}
            for n in names:rows[n]={'Id':v['containers'].get(n,'original-'+n),'Image':'candidate' if n in v['containers'] else 'original','State':{'Running':n==co.AUTH and failure!='drain-timeout','Health':{'Status':'healthy'}},'HostConfig':{'RestartPolicy':{'Name':'no','MaximumRetryCount':0}}}
            doc={'component_selected':True,'services':[{'name':n} for n in targets],'baseline':{n:{'restart_policy':{'Name':'unless-stopped','MaximumRetryCount':0}} for n in names}}
            def row(c,co,doc,n,mode='old',state=None):
                if failure=='unknown' and n==co.WORKER:raise RuntimeError('UNKNOWN_SERVICE')
                assert rows[n]['Id']==(state['containers'][n] if mode!='old' else 'original-'+n);return rows[n]
            def stop(m,n,rec):rows[n]['State']['Running']=False;calls.append(('stop',n))
            def create(d,c,co,doc,svc,mode,fence,rec,v):
                fence();n=svc['name'];assert mode=='rollback' and not rows[n]['State']['Running'];rows[n]['Id']='rollback-'+n;v['containers'][n]=rows[n]['Id'];calls.append(('create',n));return rows[n]['Id']
            def start(c,doc,svc,cid,mode,guard,rec,**kw):guard();n=svc['name'];assert mode=='rollback';rows[n]['State']['Running']=True;calls.append(('start',n))
            def orig(c,co,doc,n,rec):assert n==co.RECEIVER or failure=='drain-timeout';rows[n]['State']['Running']=True;calls.append(('original',n))
            def phase(d,m,s,phase,rec):remote['status']=routine_transition(phase)[1];calls.append(('remote',phase))
            for obj,key,value in ((co,'stop_old',stop),(co,'command',lambda *x:None),(co,'workloads',lambda:{k:2 if k=='checkpoints' else 0 for k in COUNTS}),(co.ops,'start_prepared',start),(engine,'health',lambda r:None)):
                stack.enter_context(patch.object(obj,key,value))
            for key,value in {'routine_current':lambda *x:{'SERVICES':{n:{} for n in names}},'routine_row':row,'routine_plan_files':lambda *x:None,'routine_retained':lambda *x:None,'routine_live_config':lambda *x:None,'routine_ledger':lambda *x:None,'routine_rpc':lambda *x:dict(remote),'routine_overlay':create,'routine_remote_phase':phase,'routine_start_original':orig,'routine_policy':lambda *x:None,'checkpoint':lambda *x:dict(cp,count=3) if failure=='checkpoint' else cp}.items():stack.enter_context(patch(__name__+'.'+key,value))
            stack.enter_context(contextlib.redirect_stdout(io.StringIO()))
            try:routine_web_restore(d,{}, {},{},'web',scope,doc,v,record)
            except RuntimeError:
                assert failure is not None and not calls;continue
            assert failure in (None,'drain-timeout') and v['status']=='rolled-back' and all(rows[n]['State']['Running'] for n in names)
            if failure=='drain-timeout':
                assert calls==[('original',n) for n in (co.AUTH,co.RECEIVER,co.WORKER,co.WEB)];continue
            assert [n for op,n in calls if op=='create']==list(targets);assert calls[-1]==('start',co.WEB)
            assert calls.index(('remote','restore-open'))<calls.index(('start',co.WORKER))
    print('ROUTINE_WEB_ROLLBACK_SELF_TEST=PASS (verified pre-public rollback, changed checkpoint, unknown service and remote outcome rejection; mocked operations)')


def routine_preview_maintenance_selftest():
    from unittest.mock import patch
    from types import SimpleNamespace as NS
    import runner_admission as admission
    ident='a'*64;image='sha256:'+'b'*64;run='12345678-1234-4234-8234-123456789abc'
    v={'admissionOpen':True,'session':{k:0 for k in admission.SESSION},**{k:{x:0 for x in fields} for k,fields in admission.COUNTERS.items()},**{k:0 for k in admission.ACTIVE}}
    v['previews'].update(active=1,totalReserved=1)
    child={'Id':ident,'Image':image,'RestartCount':0,'State':{'StartedAt':'fixed','Running':True},'Config':{'Labels':{'com.zoeskoul.runner':'true','com.zoeskoul.runner.purpose':'tanstack-start-preview','com.zoeskoul.runner.tanstack-run':run}}}
    def snap(_):return {ident:(image,'fixed',child['State']['Running'],child['RestartCount'])}
    c=NS(snapshot=snap,inspect=lambda *args:child);co=NS(infra_hosted_idle=lambda *args:None);a=NS(rootless=lambda *args:(NS(pw_uid=1001),'executor'));app=NS(verify_executor_socket=lambda *args:None)
    doc={'evidence':{'rootless_uid':1001}};args=(c,co,admission,a,app,{},doc,{})
    def sample(opened=True,allowed=None):return routine_preview_inventory(*args,opened,allowed)
    with patch.object(admission,'old_path',return_value=admission.HOST),patch.object(admission,'old_counters',side_effect=lambda *args:v):
        initial=sample();assert initial and not initial['idle'] and initial['inventory']==snap(None)
        for k in ('build','session','previewStartQueue','bootstrapQueue'):
            field=next(iter(v[k]));v[k][field]=1;assert sample() is None;v[k][field]=0
        for field in admission.ACTIVE:
            v[field]=1;assert sample() is None;v[field]=0
        v['previews']['quarantined']=1;assert sample() is None;v['previews']['quarantined']=0
        v['previews']['totalReserved']=2;assert sample() is None;v['previews']['totalReserved']=1
        for k in list(child['Config']['Labels']):
            prior=child['Config']['Labels'].pop(k);assert sample() is None;child['Config']['Labels'][k]=prior
        v['admissionOpen']=False;child['State']['Running']=False;v['previews']['closing']=1
        assert sample(False,initial['inventory']) is not None
        child['RestartCount']=1
        try:sample(False,initial['inventory'])
        except RuntimeError as e:assert str(e)=='ROUTINE_PREVIEW_INVENTORY_DRIFT'
        else:raise AssertionError('restart drift accepted')
        child['RestartCount']=0
        with patch.object(c,'snapshot',return_value={}):
            v['previews'].update(active=0,totalReserved=0,closing=0);assert sample(False,initial['inventory'])['idle']
    # Exercise the real maintenance adapters with a pinned admission-only
    # plan. Its original admission-only scope remains strict.
    snapshot={'project-fixture':{'admission.json':'a'*64}}
    doc['release']={'hosting_plan':{'admission_snapshot_sha256':sha(canonical(snapshot)),'pendingPublications':{'project-fixture':'operation-fixture'}}}
    doc['evidence']['hosting_plan']={'upgrade_mode':'admission-only-controller','admission_snapshot':snapshot}
    v['admissionOpen']=True;v['previews'].update(active=0,totalReserved=0,closing=0)
    with patch.object(admission,'old_path',return_value=admission.HOST),patch.object(admission,'old_counters',return_value=v),patch.object(c,'snapshot',return_value={}),patch.object(co,'infra_hosted_idle') as guard:
        assert sample()['idle'];guard.assert_called_once_with({},snapshot)
        doc['evidence']['hosting_plan']['admission_snapshot']={'unexpected':{}}
        try:sample()
        except RuntimeError as e:assert str(e)=='ROUTINE_HOSTING_SNAPSHOT_DRIFT'
        else:raise AssertionError('unreviewed hosting snapshot accepted')
    # Exercise the new renewal guard through the same actual preview fixture.
    # Preflight must accept an open, registered preview but not unknown work;
    # the mutating handoff must still demand a closed gate and true zero.
    from contextlib import ExitStack
    co.RUNNER='runner-fixture';doc={'evidence':{'rootless_uid':1001}};row={'State':{'Running':True,'Health':{'Status':'healthy'}}}
    v['admissionOpen']=True;v['previews'].update(active=1,totalReserved=1,closing=0);child['State']['Running']=True
    def guard(preflight):routine_renewal_runner_guard(c,co,admission,a,app,{},doc,preflight)
    def deny(preflight,code):
        try:guard(preflight)
        except RuntimeError as e:assert str(e)==code,(str(e),code)
        else:raise AssertionError('renewal guard accepted unsafe state')
    with ExitStack() as stack:
        for name,value in {'routine_plan_files':None,'routine_retained':None,'routine_row':row}.items():stack.enter_context(patch(__name__+'.'+name,return_value=value))
        stack.enter_context(patch.object(admission,'check_dir',side_effect=lambda *args:v['admissionOpen']))
        stack.enter_context(patch.object(admission,'old_path',return_value=admission.HOST))
        stack.enter_context(patch.object(admission,'old_counters',side_effect=lambda *args:v))
        close=stack.enter_context(patch.object(admission,'request_preview_drain'))
        guard(True);close.assert_not_called()
        deny(False,'ROUTINE_RENEWAL_RUNNER_FENCE')
        v['previews']['quarantined']=1;deny(True,'ROUTINE_RENEWAL_PREVIEW_NOT_READY');v['previews']['quarantined']=0
        field=next(iter(v['build']));v['build'][field]=1;deny(True,'ROUTINE_RENEWAL_PREVIEW_NOT_READY');v['build'][field]=0
        label=child['Config']['Labels'].pop('com.zoeskoul.runner.purpose');deny(True,'ROUTINE_RENEWAL_PREVIEW_NOT_READY');child['Config']['Labels']['com.zoeskoul.runner.purpose']=label
        v['admissionOpen']=False;deny(True,'ROUTINE_RENEWAL_RUNNER_FENCE');deny(False,'ROUTINE_RENEWAL_RUNNER_IDLE')
        v['previews'].update(active=0,totalReserved=0);deny(False,'ROUTINE_RENEWAL_EXECUTOR_BUSY')
        with patch.object(c,'snapshot',return_value={}):guard(False)
        close.assert_not_called()
    print('ROUTINE_RENEWAL_PREVIEW_PREFLIGHT_SELF_TEST=PASS (registered preview, strict post-drain zero, busy and unknown denial; no host access)')
    print('ROUTINE_PREVIEW_MAINTENANCE_SELF_TEST=PASS (preview-only readiness, busy/unknown/quarantine denial, stopped cleanup, exact drift, true zero; no host access)')



def retained_workload_selftest():
    from unittest.mock import Mock,patch
    def reject(fn):
        try:fn()
        except (RuntimeError,KeyError,TypeError):return
        raise AssertionError('retained evidence unexpectedly admitted')
    identity={'operationId':'operation-fixture','deploymentId':'deployment-fixture','fence':'1','sourceVersion':2,'artifactHash':'a'*64,'objectSha256':'b'*64,'activatedAt':'2026-12-15T05:00:00.000000+00:00','hostname':'fixture.sites.zoebuild.test'}
    counts={k:0 for k in COUNTS};counts.update(active_hosted_selections=1,checkpoints=6)
    row={'project_id':'project-fixture','identity':identity,'fingerprint':'c'*64}
    retained_sample={'workloads':counts,'retained':[row],'passive_pending':0}
    _,proof=retained_workload_evidence(retained_sample)
    doc={'evidence':{'retained_publications':proof}}
    assert not idle(counts) and retained_aware_idle(counts,proof)
    co=Mock();co.WORKLOAD_SQL='SELECT NULL';co.admin.return_value=json.dumps(retained_sample)
    assert routine_workload_idle(co,doc);assert 'READ ONLY' in co.admin.call_args.args[0] and 'ROLLBACK;' in co.admin.call_args.args[0]
    require_retained_peer(proof,{'project-fixture':identity})
    paired_identity={**identity,'customHostnames':['example.net','www.example.net'],'redirectCustomHostname':'www.example.net'}
    _,paired=retained_workload_evidence({**retained_sample,'retained':[dict(row,identity=paired_identity)]});require_retained_peer(paired,{'project-fixture':paired_identity})
    reject(lambda:require_retained_peer(paired,{'project-fixture':identity}));reject(lambda:require_retained_peer(paired,{'project-fixture':{**paired_identity,'redirectCustomHostname':'example.net'}}))
    assert 'ready.names' in retained_workload_sql('SELECT NULL') and 'r."ownerId"=cp."ownerId"' in retained_workload_sql('SELECT NULL')
    # An open publication may survive platform maintenance only with a
    # fresh positive passive count; the raw workload remains visible.
    busy_publication=dict(counts,pending_publications=1)
    assert not retained_aware_idle(busy_publication,proof)
    assert retained_aware_idle(busy_publication,proof,1)
    co.admin.return_value=json.dumps(dict(retained_sample,workloads=busy_publication))
    assert not routine_workload_idle(co,doc)
    co.admin.return_value=json.dumps(dict(retained_sample,workloads=busy_publication,passive_pending=1))
    assert routine_workload_idle(co,doc)
    for bad in (True,-1,2,None):
        co.admin.return_value=json.dumps(dict(retained_sample,workloads=busy_publication,passive_pending=bad))
        reject(lambda:routine_workload_idle(co,doc))
    for field in COUNTS-{'active_hosted_selections','pending_publications','checkpoints'}:
        co.admin.return_value=json.dumps(dict(retained_sample,workloads=dict(busy_publication,**{field:1}),passive_pending=1))
        assert not routine_workload_idle(co,doc)
    for field in COUNTS-{'active_hosted_selections','pending_publications','checkpoints'}:
        co.admin.return_value=json.dumps(dict(retained_sample,workloads=dict(counts,**{field:1})));assert not routine_workload_idle(co,doc)
    for bad in (dict(retained_sample,retained=[]),dict(retained_sample,retained=[row,row]),dict(retained_sample,retained=[dict(row,fingerprint='d'*64)]),dict(retained_sample,retained=[dict(row,identity=dict(identity,fence='2'))]),dict(retained_sample,workloads=dict(counts,active_hosted_selections=0))):
        co.admin.return_value=json.dumps(bad);reject(lambda:routine_workload_idle(co,doc))
    for bad in ({},{'other-project':identity},{'project-fixture':dict(identity,objectSha256='d'*64)}):reject(lambda:require_retained_peer(proof,bad))
    co.workloads.return_value=counts;assert not routine_workload_idle(co,{})
    import hosting_upgrade as h
    snapshot={'active':retained_active(proof),'projectsSha256':'e'*64,'containers':{'f'*64:['image','start',True,0,{}]}}
    doc={'evidence':{'retained_hosting':snapshot}}
    with patch.object(h,'retained_platform_snapshot',return_value=snapshot) as inspect:
        routine_retained_hosting(None,co,{},doc);inspect.assert_called_once_with(None,{})
        inspect.return_value=dict(snapshot,projectsSha256='0'*64);reject(lambda:routine_retained_hosting(None,co,{},doc))
    print('ROUTINE_RETAINED_WORKLOAD_SELF_TEST=PASS (exact committed DB evidence, peer identity, proved passive publication netting, all busy counters and drift denied; mocked hosts)')


def routine_worker_shutdown_selftest():
    drain='async stop(){stopping=true;if(timer)clearTimeout(timer);await inFlight;}'
    base="SIGTERM ZOEBUILD_GENERATION_WORKER=STOPPED await projectDeletions?.stop();await flyOrigins?.stop();"
    tail='await hostedPublications?.stop();await hostedGrants?.stop();await worker.stop();await db.$disconnect()'
    with tempfile.TemporaryDirectory() as tmp:
        root=P(tmp);(root/'scripts').mkdir();lib=root/'src/lib/build';lib.mkdir(parents=True)
        worker=root/'scripts/zoebuild-generation-worker.cjs'
        fly=lib/'reactPreviewFlyProvision.ts';fly.write_text(drain)
        core=lib/'reactPreviewFlyProvisionCore.ts';core.write_text('if(c.phase==="machine-pending")return;')
        pages=lib/'reactPreviewPagesProvision.ts';pages.write_text(drain)
        def proof(retain=True):
            return subprocess.run(['node','-e',routine_worker_shutdown_js(retain)],cwd=root,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=10).returncode==0
        worker.write_text(base+tail);assert proof()
        worker.write_text(base+'await pagesOrigins?.stop();'+tail);assert proof() and proof(False)
        worker.write_text(base+'pagesOrigins;'+tail);assert not proof() and not proof(False)
        worker.write_text(base+'await pagesOrigins?.stop();'+tail);pages.write_text('');assert not proof() and not proof(False)
        pages.write_text(drain);core.write_text('');assert not proof()
        core.write_text('if(c.phase==="machine-pending")return;');fly.write_text('');assert not proof()
    print('ROUTINE_WORKER_SHUTDOWN_SELF_TEST=PASS (Fly-only and Pages-aware shutdown, missing drain or unsafe retained replay denied)')


def routine_selftest():
    routine_worker_shutdown_selftest()
    public_maintenance_selftest()
    retained_workload_selftest()
    import contextlib,struct,socket,types
    from unittest.mock import patch,Mock
    import deploy as engine,activation as a,application_update as app,coordinator_peer as peer,checks as c
    def reject(fn):
        try:fn()
        except (RuntimeError,ValueError,KeyError,TypeError):return
        raise AssertionError('expected routine binding denial')
    def fixture(role,selected=True):
        appref='ghcr.io/jhector1/zoeskoul-zoebuild@sha256:'+'a'*64;runnerref='ghcr.io/jhector1/zoeskoul-runner@sha256:'+'b'*64
        cfg=app.stage_arguments('c'*40,appref if selected or role=='infra' else None,runnerref if selected or role=='web' else None)
        key='app' if role=='web' else 'runner';names=[n for n,k in a.COMPONENTS.items() if k==key]
        m={'HOSTS':{'web':['192.0.2.1','web-fixture'],'infra':['192.0.2.2','infra-fixture']},'WEB_NAMES':names if role=='web' else [],'INFRA_NAMES':names if role=='infra' else [],'PLATFORM_SYSTEM_ID':'123','CONFIGS':{role:{}}}
        plans=[{'name':n,'old_container_id':f'{i+1:064x}','old_image_id':'sha256:'+'d'*64,'candidate_image':appref if role=='web' else runnerref} for i,n in enumerate(names)]
        baseline={x['name']:{'id':x['old_container_id'],'image_id':x['old_image_id']} for x in plans}
        evidence={'platform_system_id':'123','receiver_source_parity':True,'candidate_worker_release_check':'passed' if selected else 'not-selected','ledger':{'applied':160,'pending':[]},'migration_manifest_sha256':'e'*64} if role=='web' else {'admission_open':True,'rootless_uid':1001,'isolated_admission_lifecycle_rehearsal':'passed' if selected else 'not-selected'}
        retained={'prisma_schema_and_migrations_sha256':'f'*64} if role=='web' else {'rootless_uid':1001}
        doc={'schema':1,'kind':'routine-update-preparation','role':role,'host':m['HOSTS'][role][1],'baseline_manifest_sha256':sha(canonical(m)),'release':cfg,'stage_pins':{'web':'1'*64 if cfg['app'] else None,'infra':'2'*64 if cfg['runner'] else None},'tool_sha256':'3'*64,'component_selected':selected,'services':plans,'config_sha256':{},'baseline':baseline,'retained':retained,'evidence':evidence,'activation_authorized':False}
        pins={'web':'4'*64,'infra':'5'*64};pins[role]=sha(canonical(doc));return m,cfg,pins,doc
    for role in ('web','infra'):
        for selected in (True,False):
            m,cfg,pins,doc=fixture(role,selected);tool='6'*64;s=routine_scope(m,cfg,pins,tool)
            assert s[role+'_plan']==pins[role] and s['manifest_sha256']==sha(canonical(m))
            assert routine_scope(m,cfg,dict(pins,web='7'*64),tool)!=s
            assert routine_scope(m,cfg,pins,'7'*64)!=s
            reject(lambda:routine_scope(m,cfg,dict(pins,extra='7'*64),tool))
            reject(lambda:routine_scope(m,cfg,pins,'bad'))
            with tempfile.TemporaryDirectory() as tmp:
                root=P(tmp).resolve();d=root/'update-prepared';d.mkdir();engine.atomic(d/(pins[role]+'.json'),doc)
                stage={'services':doc['services'],'retained':doc['retained'],'config_sha256':doc['config_sha256']}
                with patch.object(engine,'BASE',root),patch.object(a,'safe_root'),patch.object(app,'read_stage',return_value=stage) as read_stage:
                    assert routine_prepared(m,cfg,pins,role)==doc and read_stage.call_count==int(selected)
                    for change in ({'activation_authorized':True},{'role':'invalid'},{'baseline_manifest_sha256':'9'*64},{'release':dict(cfg,release='9'*40)}):
                        bad=dict(doc,**change);bp=dict(pins);bp[role]=sha(canonical(bad));engine.atomic(d/(bp[role]+'.json'),bad);reject(lambda:routine_prepared(m,cfg,bp,role))
                    engine.atomic(d/(pins[role]+'.json'),dict(doc,tool_sha256='9'*64));reject(lambda:routine_prepared(m,cfg,pins,role))
                    engine.atomic(d/(pins[role]+'.json'),doc)
                    if selected:
                        read_stage.return_value=dict(stage,services=[]);reject(lambda:routine_prepared(m,cfg,pins,role))
    # Actual root-owned immutable package install, deterministic replay and
    # tamper detection. No SSH, Docker, database or key enrollment.
    m,cfg,pins,doc=fixture('web');raw_io=io.BytesIO()
    with zipfile.ZipFile(raw_io,'w') as z:
        for n in app.PREPARE_MODULES:z.writestr(n,(app.HERE/n).read_bytes())
    raw=raw_io.getvalue();tool=sha(raw);s=routine_scope(m,cfg,pins,tool)
    with tempfile.TemporaryDirectory() as tmp,contextlib.ExitStack() as stack:
        root=P(tmp).resolve();(root/'runs').mkdir()
        for obj,name,value in ((engine,'BASE',root),(os,'geteuid',lambda:0),(socket,'gethostname',lambda:'web-fixture'),(a,'safe_root',lambda *args:None),(sys.modules[__name__],'safe',lambda *args:None),(peer,'install_exact',lambda p,b,mode=0o600:p.write_bytes(b))):stack.enter_context(patch.object(obj,name,value))
        stack.enter_context(patch(__name__+'.routine_prepared',return_value=doc));stack.enter_context(patch(__name__+'.routine_live',return_value={'idle':False}));stack.enter_context(contextlib.redirect_stdout(io.StringIO()))
        routine_bind_host('web',m,cfg,tool,pins,raw);routine_bind_host('web',m,cfg,tool,pins,raw)
        d=root/'runs'/s['run_id'];code=d/('routine-code-'+tool);assert engine.read(d/'routine.json')['mutation_authorized'] is False
        helper=code/'hosting_static_rollout.py';original=helper.read_bytes()
        helper.write_bytes(b'tampered');reject(lambda:routine_verify_package(code,tool));helper.write_bytes(original)
        omitted=io.BytesIO()
        with zipfile.ZipFile(omitted,'w') as z:
            for n in app.PREPARE_MODULES:
                if n!='hosting_static_rollout.py':z.writestr(n,(app.HERE/n).read_bytes())
        incomplete=omitted.getvalue();reject(lambda:routine_bind_host('web',m,cfg,sha(incomplete),pins,incomplete))
        (code/'checks.py').write_text('tampered');reject(lambda:routine_bind_host('web',m,cfg,tool,pins,raw))
    m,cfg,pins,doc=fixture('infra',False)
    budget={'memoryMiB':2048,'cpuMillis':3000,'pids':512,'reserveMemoryMiB':3072,'reserveDiskMiB':10240,'reserveInodes':100000}
    h={'bundle_sha256':sha(b'fixture-hosting-bundle'),'admission_snapshot_sha256':'b'*64,'resourceBudget':budget}
    cfg=app.stage_arguments(cfg['release'],cfg['app'],None,hosting=h)
    for bad in ({**h,'bundle_sha256':'wrong'},{**h,'resourceBudget':dict(budget,pids=True)},{**h,'resourceBudget':dict(budget,reserveMemoryMiB=1)}):reject(lambda:app.stage_arguments(cfg['release'],cfg['app'],None,hosting=bad))
    reject(lambda:app.stage_arguments(cfg['release'],cfg['app'],'ghcr.io/jhector1/zoeskoul-runner@sha256:'+'b'*64,hosting=h))
    with tempfile.TemporaryDirectory() as tmp,contextlib.ExitStack() as stack:
        root=P(tmp).resolve();(root/'runs').mkdir()
        for obj,name,value in ((engine,'BASE',root),(os,'geteuid',lambda:0),(socket,'gethostname',lambda:'infra-fixture'),(a,'safe_root',lambda *args:None),(sys.modules[__name__],'safe',lambda *args:None),(peer,'install_exact',lambda p,b,mode=0o600:p.write_bytes(b))):stack.enter_context(patch.object(obj,name,value))
        stack.enter_context(patch(__name__+'.routine_prepared',return_value=doc));stack.enter_context(patch(__name__+'.routine_live',return_value={'maintenance_ready':True}));stack.enter_context(contextlib.redirect_stdout(io.StringIO()))
        def package(data):
            buf=io.BytesIO()
            with zipfile.ZipFile(buf,'w') as z:
                for n in app.PREPARE_MODULES:z.writestr(n,(app.HERE/n).read_bytes())
                if data is not None:z.writestr('hosting.tar.gz',data)
            return buf.getvalue()
        for data in (None,b'wrong'):
            raw=package(data);reject(lambda:routine_bind_host('infra',m,cfg,sha(raw),pins,raw))
        raw=package(b'fixture-hosting-bundle');tool=sha(raw);scope=routine_scope(m,cfg,pins,tool);routine_bind_host('infra',m,cfg,tool,pins,raw)
        code=root/'runs'/scope['run_id']/('routine-code-'+tool);routine_verify_package(code,tool);(code/'hosting.tar.gz').write_bytes(b'tampered');reject(lambda:routine_verify_package(code,tool))
    print('ROUTINE_HOSTING_PACKAGE_SELF_TEST=PASS (reviewed budget and snapshot scope, optional immutable bundle binding, missing/wrong/tampered bundle rejection)')
    # Verify exact live baseline, configuration, plan, ledger and executor
    # evidence. These fixtures do not call Docker or PostgreSQL.
    for role in ('web','infra'):
        m,cfg,pins,doc=fixture(role);key='app' if role=='web' else 'runner';names=[x['name'] for x in doc['services']];m.update(SERVICES={n:{} for n in names},IMAGES={})
        rows={}
        for x in doc['services']:
            n=x['name'];x['rollback_image']='old';r={'Id':x['old_container_id'],'Image':x['old_image_id'],'State':{'Running':True,'StartedAt':'time'},'RestartCount':0,'HostConfig':{'RestartPolicy':{'Name':'unless-stopped','MaximumRetryCount':0}}};rows[n]=r
            doc['baseline'][n].update(started_at='time',restart_count=0,restart_policy=r['HostConfig']['RestartPolicy'],compose={})
        web_e=dict(doc['evidence'],idle_sample=False,workloads_sample={'checkpoints':2});infra_e=dict(doc['evidence'],runner_idle_sample=True,executor_container_count_sample=1)
        with tempfile.TemporaryDirectory() as tmp,contextlib.ExitStack() as stack:
            for obj,name,value in ((engine,'BASE',P(tmp).resolve()),(engine,'health',lambda *args:None),(c,'configure',lambda *args:None),(app,'refresh_services',lambda *args:None),(c,'inspect',lambda d,k,n:rows[n]),(a,'service_plan',lambda c,m,n,w,media=False:next(x for x in doc['services'] if x['name']==n)),(c,'checked_config',lambda n:(rows[n],[],{})),(app,'schema_hash',lambda *args:'f'*64),(app,'prepare_web',lambda *args:web_e),(app,'prepare_infra',lambda *args:infra_e)):
                stack.enter_context(patch.object(obj,name,value))
            stack.enter_context(patch(__name__+'.routine_preview_readiness',return_value=False))
            gate=stack.enter_context(patch.object(c,'verify_routine_stage_admission'))
            assert routine_live(m,cfg,role,doc)['idle'] is False
            gate.assert_called_once_with(role,doc)
            gate.side_effect=RuntimeError('HOUSEKEEPER_STAGE_ACTIVATION_RESERVATION')
            reject(lambda:routine_live(m,cfg,role,doc));gate.side_effect=None
            rows[names[0]]['RestartCount']=1;reject(lambda:routine_live(m,cfg,role,doc));rows[names[0]]['RestartCount']=0
            if role=='web':web_e['ledger']={'applied':159,'pending':[]};reject(lambda:routine_live(m,cfg,role,doc))
            else:infra_e['admission_open']=False;reject(lambda:routine_live(m,cfg,role,doc))
    # Same forced-command transport and key handling, but exact routine scope.
    m,cfg,pins,doc=fixture('infra');tool='6'*64;s=routine_scope(m,cfg,pins,tool);nonce='7'*64
    key='ssh-ed25519 '+base64.b64encode(struct.pack('>I',11)+b'ssh-ed25519'+struct.pack('>I',32)+b'x'*32).decode()
    endpoint=BASE/'runs'/s['run_id']/'coordinator-peer'/'endpoint.py';line=peer.authorized_line(key,m['HOSTS']['web'][0],endpoint,s['run_id']);assert 'restrict,command=' in line and 'NOPASSWD' not in line
    for operation in ('cutover-submit','routine-submit','execute','rollback'):
        reject(lambda:peer.validate_request(dict(peer.request(s,nonce),operation=operation),s))
    # Test the actual endpoint dispatcher, not only the common request parser.
    with tempfile.TemporaryDirectory() as tmp,contextlib.ExitStack() as stack:
        root=P(tmp).resolve();d=root/'run';d.mkdir()
        stack.enter_context(patch.object(engine,'BASE',root));stack.enter_context(patch(__name__+'.routine_context',return_value=(d,m,cfg,pins,'infra',s,doc)))
        live={'idle':False,'executor_container_count':1,'admission_open':True,'maintenance_ready':True}
        stack.enter_context(patch(__name__+'.routine_live',return_value=live))
        output=io.StringIO();stack.enter_context(contextlib.redirect_stdout(output))
        def endpoint_request(value):
            with patch.object(sys,'stdin',types.SimpleNamespace(buffer=io.BytesIO(canonical(value)))):routine_peer_entry('endpoint')
        endpoint_request(peer.request(s,nonce));result=json.loads(output.getvalue());assert result['mutation_authorized'] is False and result['readiness']==live and result['scope']==s and result['nonce']==nonce
        reject(lambda:endpoint_request(dict(peer.request(s,nonce),operation='routine-submit')))
        reject(lambda:routine_peer_entry('activate'));reject(lambda:routine_peer_entry('web-key',key))
    calls=[];remote=Mock();remote.ssh.side_effect=lambda m,r,cmd,tty=True:(calls.append((r,cmd,tty)) or (key if not tty else None))
    with patch.object(peer,'capture_public_key',return_value=key),contextlib.redirect_stdout(io.StringIO()):
        routine_peer_local(remote,m,cfg,pins,tool,'bind');assert [r for r,_,_ in calls]==['infra','infra','web'];assert all(s['run_id'] in cmd for _,cmd,tty in calls if tty)
        calls.clear();routine_peer_local(remote,m,cfg,pins,tool,'revoke');assert len(calls)==1 and calls[0][0]=='infra' and calls[0][1].endswith(' revoke')
    # Admission-only maintenance must never clear or complete a journal.
    reviewed={'project-fixture':'operation-fixture'};counts={k:0 for k in COUNTS};counts.update(pending_publications=1,checkpoints=6)
    row={'project_id':'project-fixture','operation_id':'operation-fixture','eligible':True,'fingerprint':'e'*64}
    sample={'workloads':counts,'pending':[row]};_,proof=pending_workload_evidence(sample,reviewed)
    doc={'release':{'hosting_plan':{'pendingPublications':reviewed}},'evidence':{'pending_publication_evidence':proof}}
    q=Mock();q.WORKLOAD_SQL='SELECT NULL';q.admin.return_value=json.dumps(sample)
    assert not idle(counts) and routine_workload_idle(q,doc)
    sql=q.admin.call_args.args[0];assert 'READ ONLY' in sql and 'ROLLBACK;' in sql and 'hosted-resume:' in sql and 'hosted-runtime:' in sql and 'not-admitted' in sql and 'updatedAt' in sql and 'LIMIT 129' in sql
    for k in COUNTS-{'pending_publications','checkpoints'}:
        q.admin.return_value=json.dumps(dict(sample,workloads=dict(counts,**{k:1})));assert not routine_workload_idle(q,doc)
    for bad in (dict(sample,pending=[]),dict(sample,pending=[dict(row,eligible=False)]),dict(sample,pending=[dict(row,operation_id='other')]),dict(sample,pending=[dict(row,project_id='other')]),dict(sample,pending=[dict(row,fingerprint='f'*64)]),dict(sample,workloads=dict(counts,pending_publications=2)),dict(sample,workloads=dict(counts,running_runs=False))):
        q.admin.return_value=json.dumps(bad);reject(lambda:routine_workload_idle(q,doc))
    q.workloads.return_value=counts;assert not routine_workload_idle(q,{})
    _,plain_cfg,_,_=fixture('web');plain_cfg=app.stage_arguments(plain_cfg['release'],plain_cfg['app'],None,hosting=h)
    reviewed_cfg=copy.deepcopy(plain_cfg);reviewed_cfg['hosting_plan']['pendingPublications']=reviewed
    assert app.reviewed_hosting_plan(reviewed_cfg['hosting_plan'])==reviewed_cfg['hosting_plan'] and app.staged_release_matches(plain_cfg,reviewed_cfg)
    assert not app.staged_release_matches(dict(plain_cfg,release='0'*40),reviewed_cfg)
    assert not app.staged_release_matches(dict(plain_cfg,hosting_plan=dict(plain_cfg['hosting_plan'],admission_snapshot_sha256='0'*64)),reviewed_cfg)
    for bad in ({},{'bad!':'operation-fixture'},{'project-fixture':'bad!'}, {'project-one':'same-operation','project-two':'same-operation'}):reject(lambda:app.reviewed_hosting_plan(dict(plain_cfg['hosting_plan'],pendingPublications=bad)))
    print('ROUTINE_ADMITTED_PENDING_MAINTENANCE_SELF_TEST=PASS (exact reviewed dormant intent, drift and busy workload denials, staging scope; mocked PostgreSQL)')
    print('ROUTINE_UPDATE_BINDING_SELF_TEST=PASS (four scopes, receipt and live drift, package integrity, restricted read-only peer, exact revocation; no host access)')



if __name__=='__main__':
    try:
        need(len(sys.argv) in (2,3),'ROUTINE_PEER_ARGUMENTS');(routine_transaction_entry if sys.argv[1].startswith('transaction-') else routine_peer_entry)(*sys.argv[1:])
    except (RuntimeError,OSError,ValueError,KeyError,TypeError,IndexError,subprocess.SubprocessError) as exc:
        print('ROUTINE_PEER_BLOCKED='+ (str(exc) if isinstance(exc,RuntimeError) else type(exc).__name__),file=sys.stderr,flush=True);sys.exit(1)
