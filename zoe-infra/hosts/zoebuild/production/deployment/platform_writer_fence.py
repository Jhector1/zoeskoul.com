"""Live Web-side schema fence for the combined platform activation.

Internal transaction phase only. The enclosing transaction must hold the
canonical lock and own the reviewed ingress, jobs, retained-renewal and
Infra drain phases. This module can stop the approved writer roster only
under those guards; it cannot manufacture closure evidence.
"""
import re
import time

import checks

import application_update_activation as routine
import coordinated_activation as coordinated
import coordinated_database as database
import coordinated_services as services
import mail_release as mail
import platform_schema as schema
import platform_infra as infra
import storage_release as storage
import deploy
from deploy import require as need
from coordinated_journal import digest

RECEIVER = 'zoebuild-web-zoebuild-fly-receiver-1'
SHELL = 'zoemail-public-shell'
UPSTASH = 'zoeskoul-payment-payment-upstash-relay-1'
WRITERS = frozenset((services.WEB, services.SOCIAL, services.ACCOUNTS,
                     services.PAYMENT, services.APP, services.WORKER,
                     services.AUTH, RECEIVER, SHELL, services.RELAY, UPSTASH))
RETAINED = frozenset((services.PG, services.RENEWAL))


def roster(mail_manifest):
    mail.validate(mail_manifest,allow_workspace=True)
    need(mail_manifest['cluster']==database.SYSTEM,'PLATFORM_FENCE_MAIL_CLUSTER')
    writers=set(WRITERS);retained=set(RETAINED)
    for tenant in mail_manifest['tenants']:
        project='zoemail-'+mail.route(tenant)
        for name in mail.active(tenant):
            if name.startswith('zoemail'):
                writers.add(project+'-'+name+'-1')
            elif name=='listmonk':
                retained.add(project+'-listmonk-1')
    return writers,retained


def identity(row):
    need(re.fullmatch('[0-9a-f]{64}',row['Id']) and
         re.fullmatch('sha256:[0-9a-f]{64}',row['Image']), 'PLATFORM_FENCE_CONTAINER_IDENTITY')
    return {'id':row['Id'],'image':row['Image'],'started':row['State']['StartedAt'],
            'restarts':row['RestartCount']}


def attached(row):
    return row['NetworkSettings']['Networks']


def running(row):
    return row['State']['Running'] is True and row['State']['Status']=='running' and not row['State'].get('Restarting')


def unknown_writers(rows, writers, retained):
    # Any attached peer on any network of the canonical database is in
    # scope, not just zoeskoul_db_private (Mail uses tenant DB networks).
    nets=set(attached(rows[services.PG]))
    need(services.DB in nets,'PLATFORM_FENCE_DB_NETWORK')
    for name,row in rows.items():
        if name in writers or name in retained:continue
        labels=row['Config'].get('Labels') or {}
        project=labels.get('com.docker.compose.project','') or ''
        # An extra Mail writer is drift even if it is currently stopped.
        # The public shell, ClamAV and Listmonk companions are handled separately.
        lane=labels.get('com.docker.compose.service','') or ''
        need(not (project.startswith('zoemail-') and lane.startswith('zoemail')),
             'PLATFORM_FENCE_UNKNOWN_MAIL_WRITER:'+name)
        need(not ((row['State']['Running'] or row['State'].get('Restarting')) and nets.intersection(attached(row))),
             'PLATFORM_FENCE_UNKNOWN_DATABASE_PEER:'+name)


def restart_policy(row):
    policy=row['HostConfig']['RestartPolicy']
    need(set(policy)=={'Name','MaximumRetryCount'} and
         policy['Name'] in ('no','always','unless-stopped','on-failure') and
         type(policy['MaximumRetryCount']) is int and policy['MaximumRetryCount']>=0 and
         (policy['Name']=='on-failure' or policy['MaximumRetryCount']==0),
         'PLATFORM_FENCE_RESTART_POLICY')
    return dict(policy)


def shutdown_order(mail_manifest):
    writers,_=roster(mail_manifest)
    # First remove request producers. Leave the payment and private Build
    # authorities available until their callers and workers have drained.
    tenant_web=[];tenant_workers=[]
    for tenant in mail_manifest['tenants']:
        project='zoemail-'+mail.route(tenant)
        for lane in mail.active(tenant):
            if lane=='zoemail':tenant_web.append(project+'-'+lane+'-1')
            elif lane.startswith('zoemail-'):tenant_workers.append(project+'-'+lane+'-1')
    order=(services.SOCIAL,services.WEB,services.APP,SHELL,*sorted(tenant_web),
           *sorted(tenant_workers),services.WORKER,RECEIVER,services.AUTH,
           services.ACCOUNTS,services.PAYMENT,services.RELAY,UPSTASH)
    need(len(order)==len(writers) and set(order)==writers,'PLATFORM_FENCE_SHUTDOWN_ORDER')
    return order


def capture(mail_manifest, rows, peer_manifest, peer_scope):
    """Capture exact pre-drain identities for the approved transaction plan."""
    writers,retained=roster(mail_manifest)
    need(writers|retained<=set(rows),'PLATFORM_FENCE_ROSTER_MISSING')
    unknown_writers(rows,writers,retained)
    need(all(running(rows[n]) for n in writers|retained),'PLATFORM_FENCE_BASELINE_NOT_RUNNING')
    return {'mail_manifest':digest(mail_manifest),'peer_manifest':digest(peer_manifest),
            'peer_scope':digest(peer_scope),
            'writers':{n:identity(rows[n]) for n in sorted(writers)},
            'restart_policies':{n:restart_policy(rows[n]) for n in sorted(writers)},
            'retained':{n:identity(rows[n]) for n in sorted(retained)},
            'database_networks':sorted(attached(rows[services.PG]))}


def verify_web(plan, mail_manifest, rows, session):
    writers,retained=roster(mail_manifest)
    need(plan['mail_manifest']==digest(mail_manifest) and
         set(plan['writers'])==writers and set(plan['retained'])==retained and
         writers|retained<=set(rows),'PLATFORM_FENCE_ROSTER_DRIFT')
    unknown_writers(rows,writers,retained)
    need(sorted(attached(rows[services.PG]))==plan['database_networks'],'PLATFORM_FENCE_DB_NETWORK_DRIFT')
    for name in sorted(writers):
        row=rows[name]
        need(identity(row)==plan['writers'][name],'PLATFORM_FENCE_WRITER_IDENTITY:'+name)
        verify_stopped(name,row)
    for name in sorted(retained):
        need(identity(rows[name])==plan['retained'][name] and running(rows[name]),
             'PLATFORM_FENCE_RETAINED_DRIFT:'+name)
    # Only the independently proved hosted-renewal service may retain
    # sessions in the target database. Listmonk has its own database.
    ip=attached(rows[services.RENEWAL])[services.DB]['IPAddress']
    need(bool(ip) and isinstance(session,dict) and session.get('prepared')==0 and
         isinstance(session.get('clients'),list),'PLATFORM_FENCE_DATABASE_SESSIONS')
    need(all(isinstance(s,list) and len(s)==3 and s[:2]==['zoebuild_hosted_renewal',ip]
             for s in session['clients']),'PLATFORM_FENCE_UNEXPECTED_DATABASE_SESSION')



NO_RESTART={'Name':'no','MaximumRetryCount':0}


def verify_stopped(name,row):
    state=row['State']
    need(state['Status']=='exited' and state['Running'] is False and
         not state.get('Restarting') and not state.get('OOMKilled') and
         state['ExitCode'] in (0,143) and restart_policy(row)==NO_RESTART,
         'PLATFORM_FENCE_WRITER_NOT_STOPPED:'+name)
    if name in (services.WORKER,services.AUTH):
        need(state['ExitCode']==0,'PLATFORM_FENCE_BUILD_SHUTDOWN:'+name)


def shutdown(plan, mail_manifest, *, assert_closed, assert_workload,
             record, events, rows=services.rows, command=database.command,
             clock=time.monotonic, sleep=time.sleep):
    """Internal ordered, journaled TERM-only shutdown under deployment.lock.

    The caller owns ingress, scheduler, renewal, authenticated Infra and
    product-specific drain guards. Events are the live durable journal list
    (event names); record must persist before returning. No standalone CLI.
    On uncertain TERM with a still-running process, leave admission closed
    for operator review rather than signal again or escalate to SIGKILL.
    """
    writers,retained=roster(mail_manifest)
    need(plan['mail_manifest']==digest(mail_manifest) and set(plan['writers'])==writers and
         set(plan['restart_policies'])==writers and set(plan['retained'])==retained,
         'PLATFORM_FENCE_SHUTDOWN_PLAN')
    order=shutdown_order(mail_manifest)
    def checked():
        assert_closed();assert_workload()
        live=rows()
        need(writers|retained<=set(live),'PLATFORM_FENCE_ROSTER_DRIFT')
        unknown_writers(live,writers,retained)
        need(sorted(attached(live[services.PG]))==plan['database_networks'],'PLATFORM_FENCE_DB_NETWORK_DRIFT')
        for n in writers:
            need(identity(live[n])==plan['writers'][n],'PLATFORM_FENCE_WRITER_IDENTITY:'+n)
        for n in retained:
            need(identity(live[n])==plan['retained'][n] and running(live[n]),'PLATFORM_FENCE_RETAINED_DRIFT:'+n)
        return live
    expected=[event+':'+n for n in order for event in
              ('platform-restart-disable-intent','platform-term-intent','platform-writer-stopped')]
    history=[e for e in events if e.startswith(('platform-restart-disable-intent:',
                 'platform-term-intent:','platform-writer-stopped:'))]
    need(history==expected[:len(history)],'PLATFORM_FENCE_SHUTDOWN_HISTORY')
    for name in order:
        live=checked();row=live[name];cid=row['Id']
        disable,term,done=(event+':'+name for event in ('platform-restart-disable-intent',
                               'platform-term-intent','platform-writer-stopped'))
        policy=plan['restart_policies'][name]
        if done in events:
            verify_stopped(name,row);continue
        if disable not in events:
            need(running(row) and restart_policy(row)==policy,'PLATFORM_FENCE_SHUTDOWN_BASELINE:'+name)
            record(disable,{'id':cid,'restart_policy':policy})
            need(disable in events,'PLATFORM_FENCE_JOURNAL_NOT_UPDATED')
            row=checked()[name]
        if term not in events:
            need(running(row) and restart_policy(row) in (policy,NO_RESTART),
                 'PLATFORM_FENCE_SHUTDOWN_POLICY_DRIFT:'+name)
            if restart_policy(row)!=NO_RESTART:
                command(checks.D+['update','--restart=no',cid],timeout=30)
            row=checked()[name]
            need(running(row) and restart_policy(row)==NO_RESTART,'PLATFORM_FENCE_RESTART_NOT_DISABLED:'+name)
            record(term,{'id':cid})
            need(term in events,'PLATFORM_FENCE_JOURNAL_NOT_UPDATED')
            row=checked()[name]
            need(running(row) and restart_policy(row)==NO_RESTART,'PLATFORM_FENCE_TERM_PRECONDITION:'+name)
            # docker kill with an explicit TERM is a signal, not a forced
            # kill. Unlike docker stop it does not escalate after a timeout.
            try:
                command(checks.D+['kill','--signal=SIGTERM',cid],timeout=30)
            except Exception:
                row=checked()[name]
                if running(row):raise RuntimeError('PLATFORM_FENCE_TERM_OUTCOME_REVIEW:'+name) from None
            deadline=clock()+ (960 if name in (services.WORKER,services.AUTH) else 180)
            while running(checked()[name]):
                need(clock()<deadline,'PLATFORM_FENCE_GRACE_EXPIRED:'+name)
                sleep(2)
        row=checked()[name]
        need(not running(row),'PLATFORM_FENCE_TERM_OUTCOME_REVIEW:'+name)
        verify_stopped(name,row)
        record(done,{'id':cid,'exit_code':row['State']['ExitCode']})
        need(done in events,'PLATFORM_FENCE_JOURNAL_NOT_UPDATED')
    live=checked()
    for name in writers:verify_stopped(name,live[name])


def assert_infra(d, manifest, scope):
    # Existing authenticated peer performs nonce and exact scope validation.
    result=routine.routine_rpc(d,manifest,scope)
    need(result['scope']==scope and infra.proved(result,'fenced'),
         'PLATFORM_FENCE_INFRA_NOT_DRAINED')


def run_schema(root, db, *, plan, mail_manifest, peer_directory, peer_manifest,
               peer_scope, storage_plan, storage_engine, storage_path,
               assert_ingress, assert_jobs, assert_renewal,
               assert_workload, record, events):
    """Connect the three database operations to repeated live fence checks.

    The enclosing controller must provide its real scoped guard functions,
    durable event journal and lock. No CLI or fallback guard is provided.
    The retained-renewal and workload guards must use the canonical
    handoff/checkpoint evidence, not an empty SQL connection count alone.
    """
    need(plan['peer_scope']==digest(peer_scope) and plan['peer_manifest']==digest(peer_manifest),
         'PLATFORM_FENCE_PEER_PLAN_DRIFT')
    def fenced():
        assert_ingress();assert_jobs();assert_renewal();assert_workload()
        assert_infra(peer_directory,peer_manifest,peer_scope)
        verify_web(plan,mail_manifest,services.rows(),database.query(coordinated.SESSIONS))
        # Recheck the outside fence after the database observation.
        assert_infra(peer_directory,peer_manifest,peer_scope)
        assert_ingress();assert_jobs();assert_renewal();assert_workload()
    fenced()
    state=storage.adopt_combined_drain(deploy,storage_plan,storage_engine,storage_path,assert_fenced=fenced)
    need(state['phase']=='drained' and state['combinedDrain']==storage.signature(storage_plan),
         'PLATFORM_STORAGE_DRAIN_NOT_ADOPTED')
    schema.migrate(root,db,assert_fenced=fenced,record=record,events=events)
    schema.provision(root,db,assert_fenced=fenced,record=record,events=events)
    schema.close_initial_hosting(root,db,assert_fenced=fenced,record=record,events=events)
    fenced()
