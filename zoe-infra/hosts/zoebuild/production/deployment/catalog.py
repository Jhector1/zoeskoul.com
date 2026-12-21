"""Read-only live catalog inventory; no Stripe API calls or secret output."""
import datetime, json, os, pwd, re, socket, subprocess, sys, urllib.request
D=['/usr/bin/docker','--host','unix:///var/run/docker.sock']
NAMES=('zoebuild-web-zoebuild-1','zoebuild-web-zoebuild-generation-worker-1','zoeskoul-web')
REV=re.compile(r'[a-f0-9]{64}')
KEY=re.compile(r'sk_live_[A-Za-z0-9_]+')
RELEASE_CHECK_KEYS=('ZOEBUILD_V1_LIVE_REVISION_ID','LEARNOIR_STRIPE_SECRET_KEY')
CHECKOUT_KEYS=('LEARNOIR_STRIPE_SECRET_KEY','ZOESKOUL_STRIPE_LIVE_PORTAL_CONFIGURATION_ID','ZOEBUILD_AI_STRIPE_PRICE_IDS','ZOEBUILD_AI_STRIPE_PRODUCT_IDS')
WORKER_FORBIDDEN_KEYS=(*CHECKOUT_KEYS,'STRIPE_WEBHOOK_SECRET','ZOEBUILD_AI_CREDIT_LIVE_PRODUCT_ID')
def require(ok,code):
    if not ok: raise RuntimeError(code)
def out(args):
    return subprocess.check_output(args,stderr=subprocess.DEVNULL,stdin=subprocess.DEVNULL,text=True,timeout=30).strip()
def customer_readiness(env):
    mode=env.get('ZOEBUILD_AI_CREDIT_FUNDING_MODE','')
    token=lambda name:bool(re.fullmatch(r'[A-Za-z0-9._-]{20,512}',env.get(name,'')))
    api=token('CLOUDFLARE_CUSTOM_HOSTNAME_API_TOKEN')
    return {'credit_funding_mode':mode if mode in ('off','sandbox-only','live') else 'off-or-invalid',
      'capability_availability_write_enabled':env.get('ZOEBUILD_CAPABILITY_AVAILABILITY_WRITE_ENABLED')=='1',
      'stripe_webhook_configured':bool(re.fullmatch(r'whsec_[A-Za-z0-9_]{10,}',env.get('STRIPE_WEBHOOK_SECRET',''))),
      'custom_domain_enabled':env.get('ZOEBUILD_CUSTOM_DOMAINS_ENABLED')=='1',
      'custom_domain_review_configured':env.get('ZOEBUILD_CUSTOM_DOMAIN_PROVIDER_REVIEW')=='cloudflare-saas-2026-12-14',
      'custom_domain_zone_configured':bool(re.fullmatch('[a-f0-9]{32}',env.get('CLOUDFLARE_ZONE_ID',''))),
      'custom_domain_target_configured':env.get('ZOEBUILD_CUSTOM_DOMAIN_CNAME_TARGET')=='connect.zoebuild.site',
      'custom_domain_api_token_configured':api}
def custom_domain_mount_status(row,env):
    # This is mount metadata, not a provider permission or TLS review. Do
    # not read or display the token contents during inventory.
    target='/home/node/.zoeskoul/secrets/zoebuild-custom-domain.json'
    source='/var/lib/zoebuild-deploy/media-secrets/zoebuild-custom-domain.json'
    matches=[m for m in row.get('Mounts',[]) if m.get('Destination')==target]
    mounted=len(matches)==1 and matches[0].get('Type')=='bind' and matches[0].get('Source')==source and matches[0].get('RW') is False
    conflict=any(env.get(k) for k in ('CLOUDFLARE_ZONE_ID','CLOUDFLARE_CUSTOM_HOSTNAME_API_TOKEN','CLOUDFLARE_CUSTOM_HOSTNAME_READ_TOKEN','CLOUDFLARE_CUSTOM_HOSTNAME_WRITE_TOKEN'))
    return {'custom_domain_protected_mount':mounted,'custom_domain_legacy_env_conflict':mounted and conflict,'custom_domain_provider_permissions_verified':False}

def classify(env):
    v=env.get('ZOEBUILD_V1_LIVE_REVISION_ID','');k=env.get('LEARNOIR_STRIPE_SECRET_KEY','')
    return {'production':env.get('NODE_ENV')=='production','revision_state':'valid-format' if REV.fullmatch(v) else 'invalid-format' if v else 'missing','revision':v if REV.fullmatch(v) else None,'stripe_key_mode':'live-format' if KEY.fullmatch(k) else 'test' if k.startswith('sk_test_') else 'missing' if not k else 'unsupported-format','portal_id_configured':bool(re.fullmatch(r'bpc_[A-Za-z0-9_]+',env.get('ZOESKOUL_STRIPE_LIVE_PORTAL_CONFIGURATION_ID',''))),'price_registry_configured':bool(env.get('ZOEBUILD_AI_STRIPE_PRICE_IDS')),'product_registry_configured':bool(env.get('ZOEBUILD_AI_STRIPE_PRODUCT_IDS'))}
def thumbnail_switch(env):
    value=env.get('ZOEBUILD_PROJECT_THUMBNAILS_ENABLED')
    return 'enabled' if value=='true' else 'disabled' if value=='false' else 'missing' if value in (None,'') else 'invalid'

def runner_inventory(expected_host):
    require(os.geteuid()==0 and socket.gethostname()==expected_host,'THUMBNAIL_RUNNER_HOST_IDENTITY')
    name='zoebuild-runner-runner-1'
    rows=json.loads(out(D+['container','inspect',name]));require(len(rows)==1,'THUMBNAIL_RUNNER_CARDINALITY')
    row=rows[0];labels=row['Config'].get('Labels') or {}
    require(row['Name']=='/'+name and row['State']['Running'] and labels.get('com.docker.compose.project')=='zoebuild-runner' and labels.get('com.docker.compose.service')=='runner','THUMBNAIL_RUNNER_IDENTITY')
    env=dict(e.split('=',1) for e in row['Config']['Env'] if '=' in e)
    ref=env.get('ZOEBUILD_THUMBNAIL_RENDERER_IMAGE_ID','');valid=bool(re.fullmatch(r'sha256:[a-f0-9]{64}',ref));present=False
    user=pwd.getpwnam('zoebuild-exec');require(user.pw_uid==1001,'THUMBNAIL_EXECUTOR_IDENTITY')
    d=['/usr/sbin/runuser','-u','zoebuild-exec','--','env','-u','DOCKER_HOST','-u','DOCKER_CONTEXT','XDG_RUNTIME_DIR=/run/user/1001','/usr/bin/docker','--host','unix:///run/user/1001/docker.sock']
    sec=json.loads(out(d+['info','--format','{{json .SecurityOptions}}']));require(any(x.split(',')[0]=='name=rootless' for x in sec),'THUMBNAIL_EXECUTOR_NOT_ROOTLESS')
    if valid:
        try:
            images=json.loads(out(d+['image','inspect',ref]));present=len(images)==1 and images[0].get('Id')==ref
        except (subprocess.SubprocessError,OSError,ValueError,TypeError):pass
    result={'service':name,'thumbnail_switch':thumbnail_switch(env),'zoebuild_pool':env.get('RUNNER_EXECUTION_POOL')=='zoebuild','renderer_image_pin_valid':valid,'renderer_image_present_in_rootless_executor':present,'renderer_isolation_verified':False}
    print('THUMBNAIL_RUNNER_STATUS='+json.dumps(result,sort_keys=True),flush=True)
    print('THUMBNAIL_RUNNER_STATUS_COMPLETE=PASS NO_PRODUCTION_MUTATIONS=YES',flush=True)
    return result

def decode_sql_documents(raw,count,code):
    decoder=json.JSONDecoder()
    documents=[]
    try:
        while raw.strip():
            require(len(documents)<count,code)
            raw=raw.lstrip()
            value,end=decoder.raw_decode(raw)
            documents.append(value)
            raw=raw[end:]
            require(not raw or raw[0].isspace(),code)
    except ValueError:raise RuntimeError(code) from None
    require(len(documents)==count,code)
    return documents


def inventory(expected_host,expected_cluster,customer_detail=False):
    require(os.geteuid()==0 and socket.gethostname()==expected_host,'CATALOG_HOST_IDENTITY')
    require(re.fullmatch(r'[1-9][0-9]{0,19}',expected_cluster),'CATALOG_CLUSTER_PIN')
    envs={}
    for name in NAMES:
        r=json.loads(out(D+['container','inspect',name]))[0]
        require(r['Name']=='/'+name and r['State']['Running'],'CATALOG_SERVICE_IDENTITY')
        env=dict(e.split('=',1) for e in r['Config']['Env'] if '=' in e);envs[name]=env
        row={**classify(env),**customer_readiness(env)}
        if customer_detail:
            row.update(custom_domain_mount_status(r,env))
            iid=r.get('Image','');require(bool(re.fullmatch(r'sha256:[a-f0-9]{64}',iid)),'CATALOG_IMAGE_IDENTITY')
            images=json.loads(out(D+['image','inspect',iid]));require(len(images)==1 and images[0].get('Id')==iid,'CATALOG_IMAGE_INSPECTION')
            revision=(images[0]['Config'].get('Labels') or {}).get('org.opencontainers.image.revision','')
            row.update({'application_image_id':iid,'application_revision':revision if isinstance(revision,str) and re.fullmatch('[a-f0-9]{40}',revision) else None,'thumbnail_switch':thumbnail_switch(env),'credit_live_product_configured':bool(re.fullmatch(r'prod_[A-Za-z0-9_]+',env.get('ZOEBUILD_AI_CREDIT_LIVE_PRODUCT_ID','')))})
        if name!='zoeskoul-web':
            # The real shared identity resolver; no DB connection or provider call.
            code="const f=require('./scripts/zoebuild-worker-platform-identity.cjs');console.log(f.resolveAuthorityPlatformIdentity(process.env)?'valid':'invalid')"
            try: result=out(D+['exec','-w','/app/apps/zoebuild',name,'node','-e',code])
            except (subprocess.SubprocessError,OSError): result='unavailable'
            row['authority_identity_config']=result if result in ('valid','invalid') else 'unavailable'
        print(json.dumps({'service':name,**row},sort_keys=True),flush=True)
    # Compare only the checkout consumers. The ordinary generation process
    # has no reason to hold Stripe credentials; absence is intentional.
    for key in CHECKOUT_KEYS:
        vals=[envs[name].get(key) for name in (NAMES[0],NAMES[2])]
        print(key+'_CHECKOUT_PARITY='+('MATCH' if all(vals) and len(set(vals))==1 else 'MISSING_OR_DIFFERENT'),flush=True)
    print('GENERATION_WORKER_STRIPE_SCOPE='+('EXCESS_CONFIGURATION' if any(envs[NAMES[1]].get(k) for k in WORKER_FORBIDDEN_KEYS) else 'ISOLATED'),flush=True)
    # Transaction is read-only; no plan snapshot contents, credentials or price IDs printed.
    sql='''BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout='15s'; SET LOCAL lock_timeout='3s';
SELECT json_build_object('db',current_database(),'system_id',(SELECT system_identifier::text FROM pg_control_system()),'major',current_setting('server_version_num')::int/10000,'read_only',current_setting('transaction_read_only'),'primary',NOT pg_is_in_recovery());
SELECT COALESCE(jsonb_agg(x ORDER BY x.id),'[]'::jsonb) FROM (SELECT r.id, count(b."priceId") AS binding_count, COALESCE(array_agg(b."packageKey" ORDER BY b."packageKey") FILTER (WHERE b."priceId" IS NOT NULL),ARRAY[]::varchar[]) AS package_keys FROM "PlatformBuilderCatalogRevision" r LEFT JOIN "PlatformBuilderCatalogPriceBinding" b ON b."revisionId"=r.id GROUP BY r.id ORDER BY r.id LIMIT 100) x;
COMMIT;'''
    if customer_detail:
        # Only counts and structural shape; never expose price IDs, evidence refs or terms.
        sql=sql.replace('COMMIT;',"""SELECT json_build_object('head_count',count(h.product),'pack_count',COALESCE(sum(CASE WHEN jsonb_typeof(r.configuration->'packs')='array' THEN jsonb_array_length(r.configuration->'packs') ELSE 0 END),0),'pack_array_valid',COALESCE(bool_and(jsonb_typeof(r.configuration->'packs')='array'),false)) FROM "PlatformCapabilityPolicyHead" h JOIN "PlatformCapabilityPolicyRevision" r ON r.product=h.product AND r.id=h."revisionId" WHERE h.product='builder_credit_topup';
COMMIT;""")
    lines=decode_sql_documents(out(D+['exec','-u','postgres','zoeskoul-postgres17','psql','-X','-w','-Atq','-v','ON_ERROR_STOP=1','-d','zoeskoul','-c',sql]),3 if customer_detail else 2,'CATALOG_SQL_OUTPUT')
    ident,rows=lines[:2]
    require(ident=={'db':'zoeskoul','system_id':expected_cluster,'major':17,'read_only':'on','primary':True},'CATALOG_DB_IDENTITY')
    require(isinstance(rows,list),'CATALOG_ROWS_INVALID')
    print('CATALOG_PLATFORM_DB_IDENTITY=PASS',flush=True)
    for r in rows:
        require(isinstance(r.get('id'),str) and REV.fullmatch(r['id']) and isinstance(r.get('binding_count'),int) and isinstance(r.get('package_keys'),list),'CATALOG_ROW_INVALID')
        print(json.dumps({'revision':r['id'],'binding_count':r['binding_count'],'expected_package_keys':r['package_keys']==['advanced','basic','intermediate'],'selection_matches_editor':r['id']==envs[NAMES[0]].get('ZOEBUILD_V1_LIVE_REVISION_ID'),'selection_matches_shared_web':r['id']==envs[NAMES[2]].get('ZOEBUILD_V1_LIVE_REVISION_ID')},sort_keys=True),flush=True)
    if customer_detail:
        topup=lines[2];require(set(topup)=={'head_count','pack_count','pack_array_valid'} and type(topup['head_count']) is int and 0<=topup['head_count']<=1 and type(topup['pack_count']) is int and topup['pack_count']>=0 and type(topup['pack_array_valid']) is bool,'CATALOG_TOPUP_COUNT_SHAPE')
        print('CREDIT_TOPUP_CATALOG_STATUS='+json.dumps({**topup,'stripe_prices_verified':False},sort_keys=True),flush=True)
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

def verify_credit_price(product,price,product_id,price_id,cents):
    require(re.fullmatch(r'prod_[A-Za-z0-9_]{1,150}',product_id) and re.fullmatch(r'price_[A-Za-z0-9_]{1,150}',price_id) and type(cents) is int and 500<=cents<=50000,'CREDIT_REVIEW_ARGUMENTS')
    require(product.get('id')==product_id and product.get('object')=='product' and product.get('active') is True and product.get('livemode') is True and not product.get('deleted'),'CREDIT_REVIEW_PRODUCT_INVALID')
    require(price.get('id')==price_id and price.get('object')=='price' and price.get('active') is True and price.get('livemode') is True and price.get('product')==product_id and price.get('currency')=='usd' and price.get('type')=='one_time' and price.get('billing_scheme')=='per_unit' and type(price.get('unit_amount')) is int and price['unit_amount']==cents and 'recurring' in price and price['recurring'] is None and 'custom_unit_amount' in price and price['custom_unit_amount'] is None,'CREDIT_REVIEW_PRICE_INVALID')

def stripe_reader(key):
    require(isinstance(key,str) and KEY.fullmatch(key),'CREDIT_REVIEW_LIVE_KEY_REQUIRED')
    class NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self,*args,**kwargs):return None
    opener=urllib.request.build_opener(urllib.request.ProxyHandler({}),NoRedirect())
    def retrieve(path):
        try:
            request=urllib.request.Request('https://api.stripe.com/v1/'+path,headers={'Authorization':'Bearer '+key,'Accept':'application/json'},method='GET')
            with opener.open(request,timeout=15) as response:
                raw=response.read(262145);require(response.status==200 and len(raw)<=262144,'CREDIT_REVIEW_STRIPE_RESPONSE')
            value=json.loads(raw);require(isinstance(value,dict),'CREDIT_REVIEW_STRIPE_SHAPE');return value
        except (OSError,ValueError,RuntimeError):raise RuntimeError('CREDIT_REVIEW_STRIPE_UNAVAILABLE') from None
    return retrieve

def discover_credit_prices(retrieve,product_id):
    """Read only the explicitly selected credit product; never infer approval."""
    from urllib.parse import urlencode
    require(re.fullmatch(r'prod_[A-Za-z0-9_]{1,150}',product_id),'CREDIT_REVIEW_PRODUCT_FORMAT')
    product=retrieve('products/'+product_id)
    require(product.get('id')==product_id and product.get('object')=='product' and product.get('active') is True and product.get('livemode') is True and not product.get('deleted'),'CREDIT_REVIEW_PRODUCT_INVALID')
    params={'product':product_id,'active':'true','currency':'usd','type':'one_time','limit':25}
    seen=set();eligible=[]
    for _ in range(20):
        page=retrieve('prices?'+urlencode(params))
        rows=page.get('data')
        require(page.get('object')=='list' and type(page.get('has_more')) is bool and isinstance(rows,list) and len(rows)<=25,'CREDIT_DISCOVERY_PAGE_INVALID')
        for price in rows:
            require(isinstance(price,dict),'CREDIT_DISCOVERY_PRICE_SHAPE')
            pid=price.get('id')
            require(isinstance(pid,str) and re.fullmatch(r'price_[A-Za-z0-9_]{1,150}',pid) and pid not in seen,'CREDIT_DISCOVERY_PRICE_ID')
            seen.add(pid)
            require(price.get('product')==product_id and price.get('livemode') is True,'CREDIT_DISCOVERY_PRICE_SCOPE')
            cents=price.get('unit_amount')
            if type(cents) is not int or not 500<=cents<=50000 or price.get('type')!='one_time' or price.get('currency')!='usd' or price.get('active') is not True or price.get('billing_scheme')!='per_unit' or price.get('custom_unit_amount') is not None:continue
            verify_credit_price(product,price,product_id,pid,cents)
            eligible.append({'price_id':pid,'amount_usd_minor':cents})
        if not page['has_more']:return eligible
        require(bool(rows),'CREDIT_DISCOVERY_EMPTY_PAGE')
        params['starting_after']=rows[-1]['id']
    raise RuntimeError('CREDIT_DISCOVERY_PAGE_LIMIT')


def credit_price_discovery(expected_host,cluster,requested_product):
    require(os.geteuid()==0 and socket.gethostname()==expected_host,'CREDIT_REVIEW_HOST_IDENTITY')
    inventory(expected_host,cluster,customer_detail=True)
    def snapshot():
        rows=json.loads(out(D+['container','inspect',NAMES[2]]))
        require(len(rows)==1,'CREDIT_REVIEW_WEB_CARDINALITY')
        row=rows[0]
        require(row['Name']=='/'+NAMES[2] and row['State']['Running'] is True,'CREDIT_REVIEW_WEB_IDENTITY')
        env={}
        for line in row['Config']['Env']:
            k,sep,v=line.partition('=')
            require(sep and k not in env,'CREDIT_REVIEW_WEB_ENV_SCOPE')
            env[k]=v
        return row['Id'],row['State']['StartedAt'],env
    before=snapshot();env=before[2]
    configured=env.get('ZOEBUILD_AI_CREDIT_LIVE_PRODUCT_ID','')
    product=requested_product or configured
    require(bool(product),'CREDIT_DISCOVERY_PRODUCT_REQUIRED')
    require(not configured or configured==product,'CREDIT_DISCOVERY_PRODUCT_DRIFT')
    require(env.get('NODE_ENV')=='production' and KEY.fullmatch(env.get('LEARNOIR_STRIPE_SECRET_KEY','')),'CREDIT_REVIEW_LIVE_KEY_REQUIRED')
    prices=discover_credit_prices(stripe_reader(env['LEARNOIR_STRIPE_SECRET_KEY']),product)
    require(snapshot()==before,'CREDIT_REVIEW_WEB_CHANGED')
    report={'product_id':product,'product_configured':configured==product,'funding_mode':customer_readiness(env)['credit_funding_mode'],'webhook_configured':customer_readiness(env)['stripe_webhook_configured'],'prices':prices,'activation_authorized':False}
    print('CREDIT_PRICE_DISCOVERY='+json.dumps(report,sort_keys=True),flush=True)
    print('CREDIT_PRICE_DISCOVERY=PASS NO_PROVIDER_WRITES=YES NO_COMMERCIAL_APPROVAL=YES',flush=True)


def billing_account_sql(email):
    # Encode rather than interpolate SQL text or produce raw account details.
    require(isinstance(email,str) and 3<=len(email)<=254 and re.fullmatch(r'[^\s@]+@[^\s@]+',email),'BILLING_ACCOUNT_EMAIL_INVALID')
    encoded=email.encode('utf-8').hex()
    return """BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout='15s'; SET LOCAL lock_timeout='3s';
SELECT json_build_object('db',current_database(),'system_id',(SELECT system_identifier::text FROM pg_control_system()),'major',current_setting('server_version_num')::int/10000,'read_only',current_setting('transaction_read_only'),'primary',NOT pg_is_in_recovery());
WITH owners AS (
 SELECT u.id,u."stripeCustomerId",u."billingCheckoutAttemptId",u."billingCheckoutReservedAt"
 FROM "User" u WHERE lower(u.email)=lower(convert_from(decode('EMAIL_HEX','hex'),'UTF8'))
), blocked AS (
 SELECT s.id FROM "Subscription" s JOIN owners u ON u.id=s."userId"
 WHERE s."billingProduct" IS DISTINCT FROM 'learning'
 AND NOT public.zoebuild_reviewed_legacy_subscription(s.id)
 AND NOT COALESCE(s."billingProduct"='builder_ai' AND s."stripeCustomerId"=u."stripeCustomerId"
 AND s.status IN ('canceled','incomplete_expired') AND NOT s."cancelAtPeriodEnd"
 AND (s."currentPeriodEnd"<=now() OR (s.status='incomplete_expired' AND s."currentPeriodEnd" IS NULL))
 AND EXISTS (SELECT 1 FROM "PlatformBuilderCatalogPriceBinding" b WHERE b."priceId"=s."priceId"),false)
)
SELECT json_build_object('owner_count',(SELECT count(*) FROM owners),'checkout_attempt_present',EXISTS(SELECT 1 FROM owners WHERE "billingCheckoutAttemptId" IS NOT NULL),'checkout_reservation_present',EXISTS(SELECT 1 FROM owners WHERE "billingCheckoutReservedAt" IS NOT NULL),'stripe_customer_present',EXISTS(SELECT 1 FROM owners WHERE "stripeCustomerId" IS NOT NULL),'builder_checkout_present',EXISTS(SELECT 1 FROM "PlatformProductCheckoutReservation" r JOIN owners u ON u.id=r."userId" WHERE r.product='builder_ai'),'learning_checkout_present',EXISTS(SELECT 1 FROM "PlatformProductCheckoutReservation" r JOIN owners u ON u.id=r."userId" WHERE r.product='learning'),'blocking_subscription_count',(SELECT count(*) FROM blocked),'unclassified_subscription_count',(SELECT count(*) FROM "Subscription" s JOIN owners u ON u.id=s."userId" WHERE s."billingProduct" IS NULL OR s."billingProduct" NOT IN ('learning','builder_ai')));
ROLLBACK;""".replace('EMAIL_HEX',encoded)


def billing_account_status(expected_host,cluster,email):
    require(os.geteuid()==0 and socket.gethostname()==expected_host,'CREDIT_REVIEW_HOST_IDENTITY')
    require(re.fullmatch(r'[1-9][0-9]{0,19}',cluster),'CATALOG_CLUSTER_PIN')
    raw=out(D+['exec','-u','postgres','zoeskoul-postgres17','psql','-X','-w','-Atq','-v','ON_ERROR_STOP=1','-d','zoeskoul','-c',billing_account_sql(email)]).splitlines()
    require(len(raw)==2,'BILLING_ACCOUNT_SQL_OUTPUT')
    ident,result=map(json.loads,raw)
    require(ident=={'db':'zoeskoul','system_id':cluster,'major':17,'read_only':'on','primary':True},'CATALOG_DB_IDENTITY')
    counts={'owner_count','blocking_subscription_count','unclassified_subscription_count'}
    flags={'checkout_attempt_present','checkout_reservation_present','stripe_customer_present','builder_checkout_present','learning_checkout_present'}
    require(set(result)==counts|flags and all(type(result[k]) is int and result[k]>=0 for k in counts) and all(type(result[k]) is bool for k in flags),'BILLING_ACCOUNT_RESULT_INVALID')
    require(result['owner_count']==1,'BILLING_ACCOUNT_NOT_UNIQUE')
    eligible=not (result['checkout_attempt_present'] or result['checkout_reservation_present'] or result['builder_checkout_present'] or result['blocking_subscription_count'])
    print('BILLING_ACCOUNT_STATUS='+json.dumps({**result,'free_eligibility_predicate':eligible,'funding_and_storage_verified':False},sort_keys=True),flush=True)
    print('BILLING_ACCOUNT_STATUS=PASS NO_DATABASE_MUTATIONS=YES',flush=True)


def legacy_subscription_review_sql(email):
    billing_account_sql(email)  # reuse existing input validation
    return """BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout='15s'; SET LOCAL lock_timeout='3s';
SELECT json_build_object('db',current_database(),'system_id',(SELECT system_identifier::text FROM pg_control_system()),'major',current_setting('server_version_num')::int/10000,'read_only',current_setting('transaction_read_only'),'primary',NOT pg_is_in_recovery());
WITH owners AS (SELECT id,"stripeCustomerId" FROM "User" WHERE lower(email)=lower(convert_from(decode('EMAIL_HEX','hex'),'UTF8')))
SELECT jsonb_build_object('owner_count',(SELECT count(*) FROM owners),'rows',COALESCE((SELECT jsonb_agg(x ORDER BY x.subscription_id) FROM (SELECT s."stripeSubscriptionId" AS subscription_id,s."stripeCustomerId" AS row_customer_id,u."stripeCustomerId" AS owner_customer_id,s."priceId" AS local_price,s.status::text AS local_status,s."billingProduct" AS local_product FROM "Subscription" s JOIN owners u ON u.id=s."userId" WHERE s."billingProduct" IS NULL ORDER BY s."stripeSubscriptionId" LIMIT 25) x),'[]'::jsonb));
ROLLBACK;""".replace('EMAIL_HEX',email.encode('utf-8').hex())


def legacy_subscription_classification(row,remote,env):
    """Mirror the canonical price/product identity rules; no ownership changes."""
    if remote.get('object')!='subscription' or remote.get('id')!=row['subscription_id'] or remote.get('livemode') is not True or remote.get('customer')!=row['owner_customer_id'] or row['row_customer_id']!=row['owner_customer_id']:
        return {'classification':'unverified','reason':'owner_or_mode_mismatch'}
    items=remote.get('items')
    if not isinstance(items,dict) or items.get('has_more') is not False or not isinstance(items.get('data'),list) or len(items['data'])!=1:
        return {'classification':'unverified','reason':'item_cardinality'}
    item=items['data'][0];price=item.get('price') if isinstance(item,dict) else None
    if not isinstance(price,dict) or price.get('object')!='price' or price.get('livemode') is not True or price.get('type')!='recurring':
        return {'classification':'unverified','reason':'price_shape'}
    pid=price.get('id');prod=price.get('product')
    learning=[env[k].strip() for k in ('STRIPE_PRICE_MONTHLY_ID','STRIPE_PRICE_YEARLY_ID') if env.get(k,'').strip()]
    builder=[x.strip() for x in env.get('ZOEBUILD_AI_STRIPE_PRICE_IDS','').split(',') if x.strip()]
    products=[x.strip() for x in env.get('ZOEBUILD_AI_STRIPE_PRODUCT_IDS','').split(',') if x.strip()]
    require(all(re.fullmatch(r'price_[A-Za-z0-9_]+',x) for x in learning+builder) and len(set(learning+builder))==len(learning+builder),'LEGACY_SUBSCRIPTION_PRICE_REGISTRY_INVALID')
    require(all(re.fullmatch(r'prod_[A-Za-z0-9_]+',x) for x in products) and len(set(products))==len(products),'LEGACY_SUBSCRIPTION_PRODUCT_REGISTRY_INVALID')
    meta=remote.get('metadata');hint=meta.get('billingProduct') if isinstance(meta,dict) else None
    result={'classification':'unverified','reason':'unregistered_or_conflicting_price'}
    if isinstance(pid,str) and isinstance(prod,str) and re.fullmatch(r'prod_[A-Za-z0-9_]+',prod):
        if pid in learning and prod not in products and hint!='builder_ai':result={'classification':'learning','reason':'registered_learning_price'}
        elif pid in builder and prod in products and hint=='builder_ai':result={'classification':'builder_ai','reason':'registered_builder_price_and_product'}
    status=remote.get('status')
    allowed_status={'active','canceled','incomplete','incomplete_expired','past_due','paused','trialing','unpaid'}
    return {**result,'local_price_matches':row['local_price']==pid,'local_price_missing':row['local_price'] is None,'local_status_matches':row['local_status']==status,'stripe_status':status if status in allowed_status else 'unknown'}


def legacy_subscription_review(expected_host,cluster,email):
    require(os.geteuid()==0 and socket.gethostname()==expected_host,'CREDIT_REVIEW_HOST_IDENTITY')
    require(re.fullmatch(r'[1-9][0-9]{0,19}',cluster),'CATALOG_CLUSTER_PIN')
    sql=legacy_subscription_review_sql(email)
    def read():
        ident,report=decode_sql_documents(out(D+['exec','-u','postgres','zoeskoul-postgres17','psql','-X','-w','-Atq','-v','ON_ERROR_STOP=1','-d','zoeskoul','-c',sql]),2,'LEGACY_SUBSCRIPTION_SQL_OUTPUT')
        require(ident=={'db':'zoeskoul','system_id':cluster,'major':17,'read_only':'on','primary':True},'CATALOG_DB_IDENTITY')
        require(report.get('owner_count')==1 and isinstance(report.get('rows'),list) and len(report['rows'])<25,'LEGACY_SUBSCRIPTION_SCOPE')
        return report
    before=read()
    def web():
        rows=json.loads(out(D+['container','inspect',NAMES[2]]))
        require(len(rows)==1,'CREDIT_REVIEW_WEB_CARDINALITY')
        row=rows[0]
        require(row['Name']=='/'+NAMES[2] and row['State']['Running'] is True,'CREDIT_REVIEW_WEB_IDENTITY')
        env={}
        for line in row['Config']['Env']:
            k,sep,v=line.partition('=')
            require(sep and k not in env,'CREDIT_REVIEW_WEB_ENV_SCOPE')
            env[k]=v
        return row['Id'],row['State']['StartedAt'],env
    snapshot=web();env=snapshot[2]
    require(env.get('NODE_ENV')=='production','CREDIT_REVIEW_WEB_IDENTITY')
    retrieve=stripe_reader(env.get('LEARNOIR_STRIPE_SECRET_KEY',''));results=[]
    for row in before['rows']:
        require(row.get('local_product') is None and isinstance(row.get('subscription_id'),str) and re.fullmatch(r'sub_[A-Za-z0-9_]+',row['subscription_id']),'LEGACY_SUBSCRIPTION_ROW_INVALID')
        if not isinstance(row.get('owner_customer_id'),str) or not re.fullmatch(r'cus_[A-Za-z0-9_]+',row['owner_customer_id']) or row.get('row_customer_id')!=row['owner_customer_id']:
            results.append({'classification':'unverified','reason':'local_owner_mismatch'});continue
        try:remote=retrieve('subscriptions/'+row['subscription_id'])
        except RuntimeError:results.append({'classification':'unverified','reason':'stripe_retrieval_unavailable'});continue
        results.append(legacy_subscription_classification(row,remote,env))
    require(read()==before and web()==snapshot,'LEGACY_SUBSCRIPTION_REVIEW_DRIFT')
    print('LEGACY_SUBSCRIPTION_REVIEW='+json.dumps({'rows':results,'classification_only':True},sort_keys=True),flush=True)
    print('LEGACY_SUBSCRIPTION_REVIEW=PASS NO_DATABASE_MUTATIONS=YES NO_PROVIDER_WRITES=YES',flush=True)


def credit_price_discovery_selftest():
    product='prod_fixture123';pid='price_fixture123'
    p={'id':product,'object':'product','active':True,'livemode':True}
    price={'id':pid,'object':'price','active':True,'livemode':True,'product':product,'currency':'usd','type':'one_time','billing_scheme':'per_unit','unit_amount':500,'recurring':None,'custom_unit_amount':None}
    calls=[]
    def get(path):
        calls.append(path)
        if path.startswith('products/'):return p
        if 'starting_after=' not in path:return {'object':'list','has_more':True,'data':[price]}
        return {'object':'list','has_more':False,'data':[dict(price,id='price_fixture456',unit_amount=200)]}
    assert discover_credit_prices(get,product)==[{'price_id':pid,'amount_usd_minor':500}]
    assert 'starting_after='+pid in calls[-1]
    for bad in (dict(price,livemode=False),dict(price,product='prod_wrong')):
        try:discover_credit_prices(lambda path:p if path.startswith('products/') else {'object':'list','has_more':False,'data':[bad]},product)
        except RuntimeError:pass
        else:raise AssertionError('CREDIT_DISCOVERY_UNSAFE_ACCEPTANCE')
    # The account check mirrors the current ledger eligibility predicate only.
    sql=billing_account_sql("x'@example.com")
    assert "x'@example.com" not in sql and "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY" in sql and "ROLLBACK;" in sql
    from unittest.mock import patch
    import contextlib,io
    ident={'db':'zoeskoul','system_id':'123','major':17,'read_only':'on','primary':True}
    row={'owner_count':1,'blocking_subscription_count':1,'unclassified_subscription_count':1,'checkout_attempt_present':False,'checkout_reservation_present':False,'stripe_customer_present':True,'builder_checkout_present':False,'learning_checkout_present':True}
    with patch(__name__+'.os.geteuid',return_value=0),patch(__name__+'.socket.gethostname',return_value='web'),patch(__name__+'.out',return_value=json.dumps(ident)+'\n'+json.dumps(row)),contextlib.redirect_stdout(io.StringIO()) as cap:
        billing_account_status('web','123','x@example.com')
        assert '"free_eligibility_predicate": false' in cap.getvalue() and 'x@example.com' not in cap.getvalue()
    assert decode_sql_documents('{"db":1}\n[{"a":1},\n{"a":2}]\n{"n":2}',3,'fixture')==[{'db':1},[{'a':1},{'a':2}],{'n':2}]
    for raw in ('{}\n[]\nextra','{}[]','{}','{}\n[]\n{}'):
        try:decode_sql_documents(raw,2,'fixture')
        except RuntimeError:pass
        else:raise AssertionError('SQL_FRAME_NOT_REJECTED')
    local={'subscription_id':'sub_fixture','owner_customer_id':'cus_fixture','row_customer_id':'cus_fixture','local_price':'price_learning','local_status':'canceled'}
    remote={'object':'subscription','id':'sub_fixture','livemode':True,'customer':'cus_fixture','status':'canceled','items':{'has_more':False,'data':[{'price':{'object':'price','livemode':True,'type':'recurring','id':'price_learning','product':'prod_learning'}}]},'metadata':{}}
    env={'STRIPE_PRICE_MONTHLY_ID':'price_learning','ZOEBUILD_AI_STRIPE_PRICE_IDS':'price_builder','ZOEBUILD_AI_STRIPE_PRODUCT_IDS':'prod_builder'}
    assert legacy_subscription_classification(local,remote,env)['classification']=='learning'
    assert legacy_subscription_classification(local,dict(remote,customer='cus_other'),env)['classification']=='unverified'
    assert legacy_subscription_classification(local,dict(remote,metadata={'billingProduct':'builder_ai'}),env)['classification']=='unverified'
    print('CREDIT_PRICE_DISCOVERY_SELF_TEST=PASS NO_HOST_ACCESS=YES')
    print('CATALOG_SQL_FRAMING_AND_LEGACY_REVIEW_SELF_TEST=PASS NO_HOST_ACCESS=YES')


def credit_price_review(expected_host,expected_cluster,product_id,price_id,cents_raw):
    require(os.geteuid()==0 and socket.gethostname()==expected_host,'CREDIT_REVIEW_HOST_IDENTITY')
    require(re.fullmatch(r'prod_[A-Za-z0-9_]{1,150}',product_id) and re.fullmatch(r'price_[A-Za-z0-9_]{1,150}',price_id) and re.fullmatch(r'[0-9]{3,5}',cents_raw),'CREDIT_REVIEW_ARGUMENTS')
    cents=int(cents_raw);require(500<=cents<=50000,'CREDIT_REVIEW_AMOUNT')
    # Reuse the catalog read-only database identity guard; no approval inferred.
    inventory(expected_host,expected_cluster,customer_detail=True)
    rows=json.loads(out(D+['container','inspect',NAMES[2]]));require(len(rows)==1,'CREDIT_REVIEW_WEB_CARDINALITY')
    row=rows[0];require(row['Name']=='/'+NAMES[2] and row['State']['Running'],'CREDIT_REVIEW_WEB_IDENTITY')
    env=dict(e.split('=',1) for e in row['Config']['Env'] if '=' in e)
    key=env.get('LEARNOIR_STRIPE_SECRET_KEY','');require(env.get('NODE_ENV')=='production' and KEY.fullmatch(key),'CREDIT_REVIEW_LIVE_KEY_REQUIRED')
    retrieve=stripe_reader(key)
    product=retrieve('products/'+product_id);price=retrieve('prices/'+price_id)
    verify_credit_price(product,price,product_id,price_id,cents)
    after=json.loads(out(D+['container','inspect',NAMES[2]]));require(len(after)==1 and after[0]['Id']==row['Id'] and after[0]['State']['StartedAt']==row['State']['StartedAt'] and after[0]['State']['Running'],'CREDIT_REVIEW_WEB_CHANGED')
    print('CREDIT_PRICE_REVIEW='+json.dumps({'product_id':product_id,'price_id':price_id,'amount_usd_minor':cents,'verified_at':datetime.datetime.now(datetime.timezone.utc).isoformat(),'livemode':True,'one_time':True,'product_configured_on_shared_web':env.get('ZOEBUILD_AI_CREDIT_LIVE_PRODUCT_ID')==product_id,'webhook_configured':customer_readiness(env)['stripe_webhook_configured'],'funding_mode':customer_readiness(env)['credit_funding_mode']},sort_keys=True),flush=True)
    print('CREDIT_PRICE_REVIEW=PASS NO_PROVIDER_WRITES=YES NO_COMMERCIAL_APPROVAL=YES',flush=True)

# Read the immutable Admin-owned top-up head, separately from subscription
# catalog selection. This never creates a policy or grants credits.
TOPUP_REVISION=re.compile(r'[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}')
CREDIT_REVIEW_FIELDS={'stripeLivePrice','merchantProcessingFees','paymentMethodsAndTaxes','refundsDisputesReconciliation','requiredMeteringAndResultRecovery','alertsAuditAndIncidentResponse'}

def credit_catalog_rows(cluster):
    require(isinstance(cluster,str) and re.fullmatch(r'[1-9][0-9]{0,19}',cluster),'CATALOG_CLUSTER_PIN')
    sql='''BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout='15s'; SET LOCAL lock_timeout='3s';
SELECT json_build_object('db',current_database(),'system_id',(SELECT system_identifier::text FROM pg_control_system()),'major',current_setting('server_version_num')::int/10000,'read_only',current_setting('transaction_read_only'),'primary',NOT pg_is_in_recovery());
SELECT COALESCE(json_agg(json_build_object('id',r.id,'configuration',r.configuration,'published',length(trim(r."publishedBy"))>0)),'[]'::json) FROM "PlatformCapabilityPolicyHead" h JOIN "PlatformCapabilityPolicyRevision" r ON r.product=h.product AND r.id=h."revisionId" WHERE h.product='builder_credit_topup';
ROLLBACK;'''
    ident,rows=decode_sql_documents(out(D+['exec','-u','postgres','zoeskoul-postgres17','psql','-X','-w','-Atq','-v','ON_ERROR_STOP=1','-d','zoeskoul','-c',sql]),2,'LIVE_CREDIT_CATALOG_SQL_OUTPUT')
    require(ident=={'db':'zoeskoul','system_id':cluster,'major':17,'read_only':'on','primary':True},'LIVE_CREDIT_CATALOG_DB_IDENTITY')
    return rows

def live_credit_catalog(cluster,revision):
    require(isinstance(revision,str) and TOPUP_REVISION.fullmatch(revision),'LIVE_CREDIT_CATALOG_REVISION_FORMAT')
    return reviewed_credit_head(credit_catalog_rows(cluster),revision)

def reviewed_credit_head(rows,revision):
    # The canonical Admin publisher validates economics, conversion and review
    # references before making an immutable revision active. Here enforce the
    # exact approved head, nonempty offering and minimal transport-safe shape.
    # Checkout itself still parses the canonical policy on every request.
    require(isinstance(rows,list) and len(rows)==1 and isinstance(rows[0],dict),'LIVE_CREDIT_CATALOG_MISSING')
    row=rows[0];require(set(row)=={'id','configuration','published'} and row['id']==revision and row['published'] is True,'LIVE_CREDIT_CATALOG_HEAD_DRIFT')
    cfg=row['configuration'];require(isinstance(cfg,dict) and set(cfg)=={'schemaVersion','conversionVersionId','packs'} and type(cfg['schemaVersion']) is int and cfg['schemaVersion']==1 and cfg['conversionVersionId']=='zoebuild-v12j25-owner-approved-v1','LIVE_CREDIT_CATALOG_POLICY')
    packs=cfg['packs'];require(isinstance(packs,list) and 1<=len(packs)<=16,'LIVE_CREDIT_CATALOG_EMPTY')
    seen=set()
    for p in packs:
        require(isinstance(p,dict) and set(p)=={'priceId','amountUsdMinor','creditUnits','processorFeeUpperBoundUsdNano','evidenceRefs'},'LIVE_CREDIT_PACK_SHAPE')
        require(isinstance(p['priceId'],str) and re.fullmatch(r'price_[A-Za-z0-9_]{1,150}',p['priceId']) and p['priceId'] not in seen and type(p['amountUsdMinor']) is int and 500<=p['amountUsdMinor']<=50000,'LIVE_CREDIT_PACK_PRICE')
        for k in ('creditUnits','processorFeeUpperBoundUsdNano'):
            require(isinstance(p[k],str) and re.fullmatch(r'[1-9][0-9]{0,18}',p[k]),'LIVE_CREDIT_PACK_QUANTITY')
        refs=p['evidenceRefs'];require(isinstance(refs,dict) and set(refs)==CREDIT_REVIEW_FIELDS and all(isinstance(v,str) and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._:/#-]{7,199}',v) for v in refs.values()) and len(set(refs.values()))==len(CREDIT_REVIEW_FIELDS),'LIVE_CREDIT_REVIEW_REFERENCES')
        seen.add(p['priceId'])
    return cfg

def verify_live_credit_funding(cluster,revision,product_id,env):
    require(isinstance(product_id,str) and re.fullmatch(r'prod_[A-Za-z0-9_]{1,150}',product_id),'LIVE_CREDIT_PRODUCT_FORMAT')
    require(env.get('NODE_ENV')=='production' and KEY.fullmatch(env.get('LEARNOIR_STRIPE_SECRET_KEY','')) and customer_readiness(env)['stripe_webhook_configured'],'LIVE_CREDIT_PROVIDER_NOT_CONFIGURED')
    require(env.get('ZOEBUILD_AI_CREDIT_LIVE_PRODUCT_ID','') in ('',product_id),'LIVE_CREDIT_PRODUCT_DRIFT')
    cfg=live_credit_catalog(cluster,revision)
    retrieve=stripe_reader(env['LEARNOIR_STRIPE_SECRET_KEY']);product=retrieve('products/'+product_id)
    for pack in cfg['packs']:
        verify_credit_price(product,retrieve('prices/'+pack['priceId']),product_id,pack['priceId'],pack['amountUsdMinor'])
    require(live_credit_catalog(cluster,revision)==cfg,'LIVE_CREDIT_CATALOG_CHANGED_DURING_REVIEW')
    return {'revision_id':revision,'pack_count':len(cfg['packs']),'stripe_live_prices_verified':True}


def live_credit_funding_review(cluster,settings,env):
    from activation import shared_web_funding_mode
    require(shared_web_funding_mode(settings)=='live','LIVE_CREDIT_FUNDING_SCOPE')
    return verify_live_credit_funding(cluster,settings['credit_funding']['topup_revision_id'],settings['credit_product_id'],env)


def credit_funding_preflight(expected_host,cluster,product_id):
    # Discover only the current immutable Admin-owned head; staging still
    # requires the explicitly pinned revision and reviewed policy.
    require(os.geteuid()==0 and socket.gethostname()==expected_host,'CREDIT_REVIEW_HOST_IDENTITY')
    require(re.fullmatch(r'prod_[A-Za-z0-9_]{1,150}',product_id),'LIVE_CREDIT_PRODUCT_FORMAT')
    rows=credit_catalog_rows(cluster)
    require(isinstance(rows,list) and len(rows)==1 and isinstance(rows[0],dict),'LIVE_CREDIT_CATALOG_MISSING')
    revision=rows[0].get('id');require(isinstance(revision,str) and TOPUP_REVISION.fullmatch(revision),'LIVE_CREDIT_CATALOG_REVISION_FORMAT')
    reviewed_credit_head(rows,revision)
    def shared_web():
        found=json.loads(out(D+['container','inspect',NAMES[2]]));require(isinstance(found,list) and len(found)==1,'CREDIT_REVIEW_WEB_CARDINALITY')
        row=found[0];require(row['Name']=='/'+NAMES[2] and row['State']['Running'] is True and not any(row['State'].get(k) for k in ('Restarting','Paused','OOMKilled')),'CREDIT_REVIEW_WEB_IDENTITY')
        env={}
        for line in row['Config']['Env']:
            k,sep,v=line.partition('=');require(sep and k not in env,'CREDIT_REVIEW_WEB_ENV_SCOPE');env[k]=v
        return row,env
    row,env=shared_web();proof=verify_live_credit_funding(cluster,revision,product_id,env)
    after,after_env=shared_web()
    require(after['Id']==row['Id'] and after['State']['StartedAt']==row['State']['StartedAt'] and after_env==env,'CREDIT_REVIEW_WEB_CHANGED')
    require(credit_catalog_rows(cluster)==rows,'LIVE_CREDIT_CATALOG_CHANGED_DURING_REVIEW')
    report={**proof,'funding_mode':customer_readiness(env)['credit_funding_mode'],'product_configured':env.get('ZOEBUILD_AI_CREDIT_LIVE_PRODUCT_ID')==product_id,'webhook_configured':True,'activation_authorized':False}
    print('CREDIT_FUNDING_PREFLIGHT='+json.dumps(report,sort_keys=True),flush=True)
    print('CREDIT_FUNDING_PREFLIGHT=PASS NO_PROVIDER_WRITES=YES NO_COMMERCIAL_APPROVAL=YES',flush=True)
    return report


def shared_web_release_review(expected_host,cluster,catalog_revision):
    """Read the actual commercial configuration; never select a new offer."""
    require(os.geteuid()==0 and socket.gethostname()==expected_host,'SHARED_WEB_REVIEW_HOST')
    def snapshot():
        rows=json.loads(out(D+['container','inspect',NAMES[2]]))
        require(len(rows)==1,'SHARED_WEB_REVIEW_CARDINALITY')
        row=rows[0]
        require(row['Name']=='/'+NAMES[2] and row['State']['Running'] is True and row['State'].get('Health',{}).get('Status')=='healthy','SHARED_WEB_REVIEW_HEALTH')
        env={}
        for line in row['Config']['Env']:
            k,sep,v=line.partition('=');require(sep and k not in env,'SHARED_WEB_REVIEW_ENV');env[k]=v
        return row['Id'],row['State']['StartedAt'],env
    before=snapshot();env=before[2]
    product=env.get('ZOEBUILD_AI_CREDIT_LIVE_PRODUCT_ID','')
    mode=env.get('ZOEBUILD_AI_CREDIT_FUNDING_MODE','')
    require(bool(re.fullmatch(r'prod_[A-Za-z0-9]{6,64}',product)) and mode in ('off','live') and env.get('ZOEBUILD_V1_LIVE_REVISION_ID')==catalog_revision,'SHARED_WEB_REVIEW_COMMERCIAL_SCOPE')
    result={'catalog_revision':catalog_revision,'credit_product_id':product}
    if env.get('ZOEBUILD_CAPABILITY_AVAILABILITY_WRITE_ENABLED')=='1':
        result['capability_availability']=True
    if mode=='live':
        rows=credit_catalog_rows(cluster)
        require(len(rows)==1,'SHARED_WEB_REVIEW_CATALOG_HEAD')
        revision=rows[0]['id']
        require(bool(TOPUP_REVISION.fullmatch(revision)),'SHARED_WEB_REVIEW_CATALOG_PIN')
        verify_live_credit_funding(cluster,revision,product,env)
        result['credit_funding']={'mode':'live','topup_revision_id':revision}
    require(snapshot()==before,'SHARED_WEB_REVIEW_PROCESS_DRIFT')
    print('SHARED_WEB_RELEASE_POLICY='+json.dumps(result,sort_keys=True),flush=True)


def live_credit_funding_selftest():
    import copy
    from unittest.mock import patch
    revision='12345678-1234-4123-8123-123456789abc';product_id='prod_fixture123';price_id='price_fixture123'
    settings={'image':'ghcr.io/jhector1/zoeskoul-web@sha256:'+'e'*64,'catalog_revision':'a'*64,'credit_product_id':product_id,'credit_funding':{'mode':'live','topup_revision_id':revision}}
    env={'NODE_ENV':'production','LEARNOIR_STRIPE_SECRET_KEY':'sk_live_fixture','STRIPE_WEBHOOK_SECRET':'whsec_fixture_secret'}
    pack={'priceId':price_id,'amountUsdMinor':500,'creditUnits':'500000','processorFeeUpperBoundUsdNano':'750000000','evidenceRefs':{k:'review/'+k for k in CREDIT_REVIEW_FIELDS}}
    cfg={'schemaVersion':1,'conversionVersionId':'zoebuild-v12j25-owner-approved-v1','packs':[pack]};rows=[{'id':revision,'configuration':cfg,'published':True}]
    assert reviewed_credit_head(rows,revision)==cfg
    def reject(fn):
        try:fn()
        except RuntimeError:return
        raise AssertionError('LIVE_CREDIT_FUNDING_NEGATIVE_ACCEPTED')
    reject(lambda:reviewed_credit_head([],revision))
    for mutate in (lambda r:r[0].update(id='other'),lambda r:r[0].update(published=False),lambda r:r[0]['configuration'].update(packs=[]),lambda r:r[0]['configuration']['packs'].append(copy.deepcopy(pack)),lambda r:r[0]['configuration']['packs'][0]['evidenceRefs'].pop('stripeLivePrice'),lambda r:r[0]['configuration']['packs'][0].update(amountUsdMinor=True)):
        bad=copy.deepcopy(rows);mutate(bad);reject(lambda:reviewed_credit_head(bad,revision))
    product={'id':product_id,'object':'product','active':True,'livemode':True}
    price={'id':price_id,'object':'price','active':True,'livemode':True,'product':product_id,'currency':'usd','type':'one_time','billing_scheme':'per_unit','unit_amount':500,'recurring':None,'custom_unit_amount':None}
    calls=[]
    def get(path):calls.append(path);return product if path=='products/'+product_id else price
    with patch(__name__+'.live_credit_catalog',return_value=cfg) as head,patch(__name__+'.stripe_reader',return_value=get):
        assert live_credit_funding_review('123',settings,env)=={'revision_id':revision,'pack_count':1,'stripe_live_prices_verified':True}
        assert head.call_count==2 and calls==['products/'+product_id,'prices/'+price_id]
        reject(lambda:live_credit_funding_review('123',settings,dict(env,LEARNOIR_STRIPE_SECRET_KEY='sk_test_fixture')))
        price['unit_amount']=501;reject(lambda:live_credit_funding_review('123',settings,env));price['unit_amount']=500
    with patch(__name__+'.live_credit_catalog',side_effect=[cfg,{**cfg,'packs':[]}]),patch(__name__+'.stripe_reader',return_value=get):reject(lambda:live_credit_funding_review('123',settings,env))
    print('LIVE_CREDIT_FUNDING_REVIEW_SELF_TEST=PASS (immutable head, six review fields, exact provider reads, head drift; mocked DB and Stripe)')

def credit_funding_preflight_selftest():
    from unittest.mock import patch
    import contextlib,io,copy
    rev='12345678-1234-4123-8123-123456789abc';product='prod_fixture123';price='price_fixture123'
    pack={'priceId':price,'amountUsdMinor':500,'creditUnits':'500000','processorFeeUpperBoundUsdNano':'750000000','evidenceRefs':{k:'review/'+k for k in CREDIT_REVIEW_FIELDS}}
    rows=[{'id':rev,'published':True,'configuration':{'schemaVersion':1,'conversionVersionId':'zoebuild-v12j25-owner-approved-v1','packs':[pack]}}]
    row={'Name':'/'+NAMES[2],'Id':'fixture','State':{'Running':True,'StartedAt':'fixture'},'Config':{'Env':['NODE_ENV=production','LEARNOIR_STRIPE_SECRET_KEY=sk_live_fixture','STRIPE_WEBHOOK_SECRET=whsec_fixture_secret','ZOEBUILD_AI_CREDIT_FUNDING_MODE=off']}}
    expected={'revision_id':rev,'pack_count':1,'stripe_live_prices_verified':True}
    def run(catalog,containers):
        with patch(__name__+'.os.geteuid',return_value=0),patch(__name__+'.socket.gethostname',return_value='web'),patch(__name__+'.credit_catalog_rows',side_effect=catalog),patch(__name__+'.out',side_effect=[json.dumps([x]) for x in containers]),patch(__name__+'.verify_live_credit_funding',return_value=expected) as verify,contextlib.redirect_stdout(io.StringIO()) as cap:
            result=credit_funding_preflight('web','123',product);assert verify.call_count==1
            assert 'sk_live_fixture' not in cap.getvalue() and price not in cap.getvalue()
            return result
    assert run([rows,rows],[row,row])=={**expected,'funding_mode':'off','product_configured':False,'webhook_configured':True,'activation_authorized':False}
    drift=copy.deepcopy(row);drift['Id']='replacement'
    for catalogue,containers in (([[]],[]),([rows,[]],[row,row]),([rows],[row,drift])):
        try:run(catalogue,containers)
        except RuntimeError:pass
        else:raise AssertionError('CREDIT_PREFLIGHT_NEGATIVE_ACCEPTED')
    print('CREDIT_FUNDING_PREFLIGHT_SELF_TEST=PASS (active head, exact live review reuse, container drift, redaction; mocked host)')

def selftest():
    credit_price_discovery_selftest()
    live_credit_funding_selftest()
    credit_funding_preflight_selftest()
    valid={'NODE_ENV':'production','ZOEBUILD_V1_LIVE_REVISION_ID':'a'*64,'LEARNOIR_STRIPE_SECRET_KEY':'sk_live_fixture'}
    assert classify(valid)['stripe_key_mode']=='live-format'
    assert classify(valid)['revision_state']=='valid-format'
    for k in ('ZOEBUILD_V1_LIVE_REVISION_ID','LEARNOIR_STRIPE_SECRET_KEY'):
        assert 'fixture' not in json.dumps(classify(dict(valid,**{k:'sk_test_fixture'})))
    assert classify({})['revision_state']=='missing'
    assert classify({'LEARNOIR_STRIPE_SECRET_KEY':'sk_test_fixture'})['stripe_key_mode']=='test'
    cfg={'ZOEBUILD_AI_CREDIT_FUNDING_MODE':'live','STRIPE_WEBHOOK_SECRET':'whsec_secret_fixture_test','CLOUDFLARE_CUSTOM_HOSTNAME_API_TOKEN':'a'*30}
    result=customer_readiness(cfg)
    assert result['credit_funding_mode']=='live' and result['stripe_webhook_configured'] and result['custom_domain_api_token_configured']
    assert not customer_readiness({**cfg,'CLOUDFLARE_CUSTOM_HOSTNAME_API_TOKEN':'short'})['custom_domain_api_token_configured']
    assert not customer_readiness({})['custom_domain_api_token_configured']
    assert not customer_readiness({})['capability_availability_write_enabled']
    assert customer_readiness({'ZOEBUILD_CAPABILITY_AVAILABILITY_WRITE_ENABLED':'1'})['capability_availability_write_enabled']
    assert not customer_readiness({'ZOEBUILD_CAPABILITY_AVAILABILITY_WRITE_ENABLED':'true'})['capability_availability_write_enabled']
    m={'Mounts':[{'Destination':'/home/node/.zoeskoul/secrets/zoebuild-custom-domain.json','Source':'/var/lib/zoebuild-deploy/media-secrets/zoebuild-custom-domain.json','Type':'bind','RW':False}]}
    assert custom_domain_mount_status(m,{})['custom_domain_protected_mount'] and not custom_domain_mount_status(m,{})['custom_domain_provider_permissions_verified']
    assert custom_domain_mount_status(m,cfg)['custom_domain_legacy_env_conflict']
    assert not custom_domain_mount_status({'Mounts':[dict(m['Mounts'][0],RW=True)]},{})['custom_domain_protected_mount']
    assert all(secret not in json.dumps(result) for secret in ('whsec_secret_fixture_test','a'*30,'b'*30))
    prod={'id':'prod_fixture','object':'product','active':True,'livemode':True}
    price={'id':'price_fixture','object':'price','active':True,'livemode':True,'product':'prod_fixture','currency':'usd','type':'one_time','billing_scheme':'per_unit','unit_amount':500,'recurring':None,'custom_unit_amount':None}
    verify_credit_price(prod,price,'prod_fixture','price_fixture',500)
    for p,q in [(dict(prod,active=False),price),(dict(prod,livemode=False),price),(dict(prod,deleted=True),price),(prod,dict(price,product='prod_other')),(prod,dict(price,unit_amount=499)),(prod,dict(price,livemode=False)),(prod,dict(price,recurring={})),(prod,dict(price,custom_unit_amount={})),(prod,dict(price,active=False)),(prod,dict(price,currency='eur'))]:
        try:verify_credit_price(p,q,'prod_fixture','price_fixture',500)
        except RuntimeError:pass
        else:raise RuntimeError('CREDIT_REVIEW_NEGATIVE_TEST_FAILED')
    print('CREDIT_PRICE_REVIEW_SELF_TEST=PASS (1 positive, 10 negative; no provider access)')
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
    from unittest.mock import patch
    from types import SimpleNamespace
    for v,wanted in ((None,'missing'),('true','enabled'),('false','disabled'),('secret-fixture','invalid')):
        assert thumbnail_switch({} if v is None else {'ZOEBUILD_PROJECT_THUMBNAILS_ENABLED':v})==wanted
    ref='sha256:'+'a'*64
    container={'Name':'/zoebuild-runner-runner-1','State':{'Running':True},'Config':{'Labels':{'com.docker.compose.project':'zoebuild-runner','com.docker.compose.service':'runner'},'Env':['RUNNER_EXECUTION_POOL=zoebuild','ZOEBUILD_PROJECT_THUMBNAILS_ENABLED=true','ZOEBUILD_THUMBNAIL_RENDERER_IMAGE_ID='+ref,'SECRET=never-print']}}
    with patch(__name__+'.os.geteuid',return_value=0),patch(__name__+'.socket.gethostname',return_value='infra'),patch(__name__+'.pwd.getpwnam',return_value=SimpleNamespace(pw_uid=1001)),patch(__name__+'.out',side_effect=[json.dumps([container]),json.dumps(['name=rootless']),json.dumps([{'Id':ref}])]) as calls,contextlib.redirect_stdout(io.StringIO()) as cap:
        report=runner_inventory('infra');assert report['renderer_image_present_in_rootless_executor'] and report['thumbnail_switch']=='enabled' and not report['renderer_isolation_verified']
        assert 'never-print' not in cap.getvalue() and ref not in cap.getvalue()
        assert 'unix:///run/user/1001/docker.sock' in calls.call_args.args[0]
    print('CUSTOMER_ACTIVATION_INVENTORY_SELF_TEST=PASS (switch classification, exact rootless renderer lookup and redaction; mocked Docker)')
if __name__=='__main__':
    try:
        if len(sys.argv)==5 and sys.argv[1]=='legacy-subscription-review':legacy_subscription_review(*sys.argv[2:])
        elif len(sys.argv)==5 and sys.argv[1]=='billing-account-status':billing_account_status(*sys.argv[2:])
        elif len(sys.argv)==5 and sys.argv[1]=='credit-price-discovery':credit_price_discovery(*sys.argv[2:])
        elif len(sys.argv)==7 and sys.argv[1]=='credit-price-review':credit_price_review(*sys.argv[2:])
        elif len(sys.argv)==5 and sys.argv[1]=='credit-funding-preflight':credit_funding_preflight(*sys.argv[2:])
        elif len(sys.argv)==3 and sys.argv[1]=='runner-thumbnails':runner_inventory(sys.argv[2])
        else:inventory(*sys.argv[1:],customer_detail=True)
    except (RuntimeError,subprocess.SubprocessError,OSError,ValueError,KeyError,TypeError,IndexError) as e:
        print('CATALOG_STATUS_BLOCKED='+(str(e) if isinstance(e,RuntimeError) else type(e).__name__),file=sys.stderr);sys.exit(1)
