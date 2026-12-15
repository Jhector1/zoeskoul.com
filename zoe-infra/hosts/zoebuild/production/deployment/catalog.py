"""Read-only live catalog inventory; no Stripe API calls or secret output."""
import json, os, re, socket, subprocess, sys
D=['/usr/bin/docker','--host','unix:///var/run/docker.sock']
NAMES=('zoebuild-web-zoebuild-1','zoebuild-web-zoebuild-generation-worker-1','zoeskoul-web')
REV=re.compile(r'[a-f0-9]{64}')
KEY=re.compile(r'sk_live_[A-Za-z0-9_]+')
RELEASE_CHECK_KEYS=('ZOEBUILD_V1_LIVE_REVISION_ID','LEARNOIR_STRIPE_SECRET_KEY')
def require(ok,code):
    if not ok: raise RuntimeError(code)
def out(args):
    return subprocess.check_output(args,stderr=subprocess.DEVNULL,stdin=subprocess.DEVNULL,text=True,timeout=30).strip()
def customer_readiness(env):
    mode=env.get('ZOEBUILD_AI_CREDIT_FUNDING_MODE','')
    token=lambda name:bool(re.fullmatch(r'[A-Za-z0-9._-]{20,512}',env.get(name,'')))
    read=token('CLOUDFLARE_CUSTOM_HOSTNAME_READ_TOKEN');write=token('CLOUDFLARE_CUSTOM_HOSTNAME_WRITE_TOKEN')
    return {'credit_funding_mode':mode if mode in ('off','sandbox-only','live') else 'off-or-invalid',
      'stripe_webhook_configured':bool(re.fullmatch(r'whsec_[A-Za-z0-9_]{10,}',env.get('STRIPE_WEBHOOK_SECRET',''))),
      'custom_domain_enabled':env.get('ZOEBUILD_CUSTOM_DOMAINS_ENABLED')=='1',
      'custom_domain_review_configured':env.get('ZOEBUILD_CUSTOM_DOMAIN_PROVIDER_REVIEW')=='cloudflare-saas-2026-12-14',
      'custom_domain_zone_configured':bool(re.fullmatch('[a-f0-9]{32}',env.get('CLOUDFLARE_ZONE_ID',''))),
      'custom_domain_target_configured':env.get('ZOEBUILD_CUSTOM_DOMAIN_CNAME_TARGET')=='connect.zoebuild.site',
      'custom_domain_read_token_configured':read,'custom_domain_write_token_configured':write,
      'custom_domain_token_separation_configured':read and write and env.get('CLOUDFLARE_CUSTOM_HOSTNAME_READ_TOKEN')!=env.get('CLOUDFLARE_CUSTOM_HOSTNAME_WRITE_TOKEN')}
def classify(env):
    v=env.get('ZOEBUILD_V1_LIVE_REVISION_ID','');k=env.get('LEARNOIR_STRIPE_SECRET_KEY','')
    return {'production':env.get('NODE_ENV')=='production','revision_state':'valid-format' if REV.fullmatch(v) else 'invalid-format' if v else 'missing','revision':v if REV.fullmatch(v) else None,'stripe_key_mode':'live-format' if KEY.fullmatch(k) else 'test' if k.startswith('sk_test_') else 'missing' if not k else 'unsupported-format','portal_id_configured':bool(re.fullmatch(r'bpc_[A-Za-z0-9_]+',env.get('ZOESKOUL_STRIPE_LIVE_PORTAL_CONFIGURATION_ID',''))),'price_registry_configured':bool(env.get('ZOEBUILD_AI_STRIPE_PRICE_IDS')),'product_registry_configured':bool(env.get('ZOEBUILD_AI_STRIPE_PRODUCT_IDS'))}
def inventory(expected_host,expected_cluster):
    require(os.geteuid()==0 and socket.gethostname()==expected_host,'CATALOG_HOST_IDENTITY')
    require(re.fullmatch(r'[1-9][0-9]{0,19}',expected_cluster),'CATALOG_CLUSTER_PIN')
    envs={}
    for name in NAMES:
        r=json.loads(out(D+['container','inspect',name]))[0]
        require(r['Name']=='/'+name and r['State']['Running'],'CATALOG_SERVICE_IDENTITY')
        env=dict(e.split('=',1) for e in r['Config']['Env'] if '=' in e);envs[name]=env
        row={**classify(env),**customer_readiness(env)}
        if name!='zoeskoul-web':
            # The real shared identity resolver; no DB connection or provider call.
            code="const f=require('./scripts/zoebuild-worker-platform-identity.cjs');console.log(f.resolveAuthorityPlatformIdentity(process.env)?'valid':'invalid')"
            try: result=out(D+['exec','-w','/app/apps/zoebuild',name,'node','-e',code])
            except (subprocess.SubprocessError,OSError): result='unavailable'
            row['authority_identity_config']=result if result in ('valid','invalid') else 'unavailable'
        print(json.dumps({'service':name,**row},sort_keys=True),flush=True)
    for key in ('ZOEBUILD_V1_LIVE_REVISION_ID','LEARNOIR_STRIPE_SECRET_KEY','ZOESKOUL_STRIPE_LIVE_PORTAL_CONFIGURATION_ID','ZOEBUILD_AI_STRIPE_PRICE_IDS','ZOEBUILD_AI_STRIPE_PRODUCT_IDS'):
        vals=[e.get(key) for e in envs.values()];print(key+'_PARITY='+('MATCH' if all(vals) and len(set(vals))==1 else 'MISSING_OR_DIFFERENT'),flush=True)
    # Transaction is read-only; no plan snapshot contents, credentials or price IDs printed.
    sql='''BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout='15s'; SET LOCAL lock_timeout='3s';
SELECT json_build_object('db',current_database(),'system_id',(SELECT system_identifier::text FROM pg_control_system()),'major',current_setting('server_version_num')::int/10000,'read_only',current_setting('transaction_read_only'),'primary',NOT pg_is_in_recovery());
SELECT COALESCE(json_agg(x ORDER BY x.id),'[]'::json) FROM (SELECT r.id, count(b."priceId") AS binding_count, COALESCE(array_agg(b."packageKey" ORDER BY b."packageKey") FILTER (WHERE b."priceId" IS NOT NULL),ARRAY[]::varchar[]) AS package_keys FROM "PlatformBuilderCatalogRevision" r LEFT JOIN "PlatformBuilderCatalogPriceBinding" b ON b."revisionId"=r.id GROUP BY r.id ORDER BY r.id LIMIT 100) x;
COMMIT;'''
    lines=out(D+['exec','-u','postgres','zoeskoul-postgres17','psql','-X','-w','-Atq','-v','ON_ERROR_STOP=1','-d','zoeskoul','-c',sql]).splitlines()
    require(len(lines)==2,'CATALOG_SQL_OUTPUT')
    ident,rows=map(json.loads,lines)
    require(ident=={'db':'zoeskoul','system_id':expected_cluster,'major':17,'read_only':'on','primary':True},'CATALOG_DB_IDENTITY')
    require(isinstance(rows,list),'CATALOG_ROWS_INVALID')
    print('CATALOG_PLATFORM_DB_IDENTITY=PASS',flush=True)
    for r in rows:
        require(isinstance(r.get('id'),str) and REV.fullmatch(r['id']) and isinstance(r.get('binding_count'),int) and isinstance(r.get('package_keys'),list),'CATALOG_ROW_INVALID')
        print(json.dumps({'revision':r['id'],'binding_count':r['binding_count'],'expected_package_keys':r['package_keys']==['advanced','basic','intermediate'],'selection_matches_worker':r['id']==envs[NAMES[1]].get('ZOEBUILD_V1_LIVE_REVISION_ID')},sort_keys=True),flush=True)
    print('CATALOG_REVISIONS_REPORTED='+str(len(rows)),flush=True)
    print('CATALOG_STATUS=COLLECTED (not commercial approval)',flush=True)
    print('NO_STRIPE_CALLS_OR_DATABASE_MUTATIONS=YES',flush=True)
    return rows

def release_check_environment(web,worker,rows,expected_revision):
    # The selected catalog is owned by Web checkout. The worker's existing
    # --release-check invokes that policy, but --run does not. Supply only the
    # two inputs required by that check, only to the ephemeral check container.
    # Do not mutate the source Compose files or the long-lived worker.
    require(isinstance(expected_revision,str) and REV.fullmatch(expected_revision),'CATALOG_RELEASE_PIN_INVALID')
    web_row,_,web_service=web
    worker_row,_,worker_service=worker
    def checked_env(row,svc):
        actual=dict(item.split('=',1) for item in row['Config']['Env'] if '=' in item)
        resolved=svc.get('environment') or {}
        require(isinstance(resolved,dict) and actual.get('NODE_ENV')=='production','CATALOG_RELEASE_ENV_INVALID')
        for k in RELEASE_CHECK_KEYS:
            require((actual.get(k) or '')==(resolved.get(k) or ''),'CATALOG_RELEASE_ENV_DRIFT:'+k)
        return actual
    src=checked_env(web_row,web_service);dst=checked_env(worker_row,worker_service)
    require(src.get(RELEASE_CHECK_KEYS[0])==expected_revision,'CATALOG_WEB_SELECTION_NOT_PINNED')
    require(KEY.fullmatch(src.get(RELEASE_CHECK_KEYS[1],'')),'CATALOG_WEB_LIVE_KEY_INVALID')
    selected=[r for r in rows if r.get('id')==expected_revision]
    require(len(selected)==1 and selected[0].get('binding_count')==3 and selected[0].get('package_keys')==['advanced','basic','intermediate'],'CATALOG_SELECTED_BINDINGS_INVALID')
    for k in RELEASE_CHECK_KEYS:
        require(not dst.get(k) or dst[k]==src[k],'CATALOG_WORKER_SELECTION_CONFLICT:'+k)
    print('CATALOG_SELECTED_REVISION_BINDINGS=PASS',flush=True)
    print('CANDIDATE_COMMERCIAL_CONFIGURATION_SCOPE=EPHEMERAL_RELEASE_CHECK_ONLY',flush=True)
    return {k:src[k] for k in RELEASE_CHECK_KEYS}

def selftest():
    valid={'NODE_ENV':'production','ZOEBUILD_V1_LIVE_REVISION_ID':'a'*64,'LEARNOIR_STRIPE_SECRET_KEY':'sk_live_fixture'}
    assert classify(valid)['stripe_key_mode']=='live-format'
    assert classify(valid)['revision_state']=='valid-format'
    for k in ('ZOEBUILD_V1_LIVE_REVISION_ID','LEARNOIR_STRIPE_SECRET_KEY'):
        assert 'fixture' not in json.dumps(classify(dict(valid,**{k:'sk_test_fixture'})))
    assert classify({})['revision_state']=='missing'
    assert classify({'LEARNOIR_STRIPE_SECRET_KEY':'sk_test_fixture'})['stripe_key_mode']=='test'
    cfg={'ZOEBUILD_AI_CREDIT_FUNDING_MODE':'live','STRIPE_WEBHOOK_SECRET':'whsec_secret_fixture_test','CLOUDFLARE_CUSTOM_HOSTNAME_READ_TOKEN':'a'*30,'CLOUDFLARE_CUSTOM_HOSTNAME_WRITE_TOKEN':'b'*30}
    result=customer_readiness(cfg)
    assert result['credit_funding_mode']=='live' and result['stripe_webhook_configured'] and result['custom_domain_token_separation_configured']
    assert not customer_readiness({**cfg,'CLOUDFLARE_CUSTOM_HOSTNAME_WRITE_TOKEN':'a'*30})['custom_domain_token_separation_configured']
    assert not customer_readiness({})['custom_domain_read_token_configured']
    assert all(secret not in json.dumps(result) for secret in ('whsec_secret_fixture_test','a'*30,'b'*30))
    print('CATALOG_STATUS_SELF_TEST=PASS (no host access; customer readiness redaction)')
    import contextlib,io
    rev='a'*64; key='sk_live_fixture_not_for_output'
    def fixture(env,resolved=None):
        return ({'Config':{'Env':[k+'='+v for k,v in env.items()]}},[],{'environment':env if resolved is None else resolved})
    src={'NODE_ENV':'production',RELEASE_CHECK_KEYS[0]:rev,RELEASE_CHECK_KEYS[1]:key,'UNRELATED_SECRET':'never-copy'}
    dst={'NODE_ENV':'production'}
    rows=[{'id':rev,'binding_count':3,'package_keys':['advanced','basic','intermediate']}]
    with contextlib.redirect_stdout(io.StringIO()) as cap:
        result=release_check_environment(fixture(src),fixture(dst),rows,rev)
        assert result=={RELEASE_CHECK_KEYS[0]:rev,RELEASE_CHECK_KEYS[1]:key}
        assert release_check_environment(fixture(src),fixture(dict(dst,**result)),rows,rev)==result
    assert key not in cap.getvalue() and 'never-copy' not in cap.getvalue()
    bad=[(fixture(src),fixture(dst),rows,'b'*64),
         (fixture(dict(src,LEARNOIR_STRIPE_SECRET_KEY='sk_test_fixture')),fixture(dst),rows,rev),
         (fixture(src),fixture(dst),[],rev),
         (fixture(src),fixture(dst),[dict(rows[0],binding_count=2)],rev),
         (fixture(src),fixture(dst),[dict(rows[0],package_keys=['advanced','basic','basic'])],rev),
         (fixture(src),fixture(dict(dst,ZOEBUILD_V1_LIVE_REVISION_ID='b'*64)),rows,rev),
         (fixture(src),fixture(dict(dst,LEARNOIR_STRIPE_SECRET_KEY='sk_live_different')),rows,rev),
         (fixture(src,dict(src,LEARNOIR_STRIPE_SECRET_KEY='sk_live_different')),fixture(dst),rows,rev),
         (fixture(src),fixture(dst),rows+rows,rev),
         (fixture(dict(src,NODE_ENV='development')),fixture(dst),rows,rev)]
    for args in bad:
        try:release_check_environment(*args)
        except RuntimeError as e:assert key not in str(e)
        else:raise RuntimeError('CATALOG_RELEASE_NEGATIVE_TEST_FAILED')
    print('CATALOG_RELEASE_ENV_SELF_TEST=PASS (2 positive, 10 negative; no host access)')
if __name__=='__main__':
    try:inventory(*sys.argv[1:])
    except (RuntimeError,subprocess.SubprocessError,OSError,ValueError,KeyError,TypeError,IndexError) as e:
        print('CATALOG_STATUS_BLOCKED='+(str(e) if isinstance(e,RuntimeError) else type(e).__name__),file=sys.stderr);sys.exit(1)
