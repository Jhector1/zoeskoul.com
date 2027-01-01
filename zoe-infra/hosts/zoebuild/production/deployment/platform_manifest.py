"""Source-bound release inventory. No credentials or inferred approvals."""
import copy
import csv
import activation
from pathlib import Path
import re

import application_update_activation as routine
import coordinated_database as database
import coordinated_services as services
import platform_replacement as replacement
import platform_schema as schema
import storage_release as storage
from coordinated_journal import digest
from deploy import require as need, sha

ROOT = Path(__file__).resolve().parents[5]
INVENTORY = '9e04b43055912c151e371bb134591060c15ffbd07d1afea5c5d275fd6dec858a'
ROSTER = {
    'accounts': ['accounts'],
    'payment': ['payment', 'payment-upstash-relay', 'stripe-relay'],
    'web': ['web', 'social-challenge-scheduler'],
    'zoeai': list(storage.AI),
    'zoebuild': list(storage.BUILD),
    'zoehosting': list(storage.HOSTING),
    'zoemail': ['zoemail', 'zoemail-archive', 'zoemail-projection', 'zoemail-public-shell'],
    'zoestorage': [storage.GATE],
    'runner': ['zoebuild-runner', 'zoeskoul-learning-runner'],
    'ingress-signer': ['zoebuild-ingress-signer'],
    'hosted-runtime': ['publish-pilot'],
    'learning-admin': ['learning-admin'],
}
PHASES = ('admission','maintenance','infra-fence','shutdown','schema','adoption',
          'payment-fence','infra-replace','peers','storage','shell','signer','hosting',
          'acceptance','payment-open','infra-open','traffic','schedulers')
INPUTS = ('scope.json','storage.json','compatibility.json','original.Caddyfile',
          'closed.Caddyfile','migration.url','operator.url','qualification.json')


AI_FLAGS={'ZOEAI_IMAGE_ENABLED':'1','ZOEAI_VIDEO_ENABLED':'1','ZOEBUILD_LIVE_WEB_SEARCH':'1'}
MEDIA_ROUTES={'media.image.generate','media.video.generate','media.video.poll'}
AI_LANES={'zoeai':None,'interactive':{'chat.respond','website.edit','email.design','email.propose'},
          'generation':{'application.generate','website.generate'},'media':MEDIA_ROUTES,
          'research':{'research.web.search'}}
CAPABILITIES=sorted(set.union(*(s for s in AI_LANES.values() if s)))
BILLING='/opt/zoeskoul/secrets/zoebuild-billing-approval'
BILLING_TARGET='/run/zoebuild-billing-approval'


def ai_profile(doc):
    # Apply to candidate Compose only. Never modify the current/rollback group
    # or put a provider credential in Build, the journal or command arguments.
    result=copy.deepcopy(doc)
    remote=result['remote']
    for product,lanes in [('zoeai',storage.AI),('zoebuild',storage.BUILD)]:
        for lane in lanes:
            service=remote[product]['services'][lane]
            env=service.setdefault('environment',{})
            need(not any(k in env for k in ('OPENAI_API_KEY','GEMINI_API_KEY','ZOEAI_DATA_KEY',
                 'ZOEAI_BUILD_SECRET')),'PLATFORM_AI_INLINE_SECRET')
            mounts=service.get('volumes',[])
            provider=[m for m in mounts if m.get('target')==activation.GEMINI_TARGET
                      or m.get('source')==str(activation.GEMINI_HOST)]
            need(all(m.get('source')==str(activation.GEMINI_HOST)
                     and m.get('target')==activation.GEMINI_TARGET and m.get('read_only') is True
                     and m.get('type')=='bind' for m in provider),'PLATFORM_AI_PROVIDER_MOUNT')
            mounts=[m for m in mounts if m not in provider]
            if product=='zoeai':
                approvals=[m for m in mounts if m.get('target')==BILLING_TARGET]
                need(all(m.get('source')==BILLING and m.get('read_only') is True for m in approvals)
                     and len(approvals)==len(mounts)<=1,'PLATFORM_AI_APPROVAL_MOUNT')
                mounts=[activation.secret_mount(BILLING,BILLING_TARGET),*([activation.gemini_mount()]
                        if lane in ('media','zoeai') else [])]
            if mounts or 'volumes' in service:service['volumes']=mounts
            if lane in (*storage.BUILD[:2],'zoeai','media'):env.update(AI_FLAGS)
            elif lane=='research':env['ZOEBUILD_LIVE_WEB_SEARCH']='1'
    return result


def manifest(root=ROOT):
    raw=(root/'zoe-infra/production/image-inventory-v3.tsv').read_bytes()
    need(sha(raw)==INVENTORY,'PLATFORM_IMAGE_INVENTORY_DRIFT')
    rows=list(csv.DictReader(raw.decode().splitlines(),delimiter='\t'))
    images={r.pop('service'):r for r in rows}
    need(len(rows)==len(images) and set(images)==set(ROSTER),'PLATFORM_IMAGE_ROSTER')
    for key,r in images.items():
        need(re.fullmatch(r'ghcr\.io/jhector1/zoeskoul-[a-z-]+@sha256:[a-f0-9]{64}',r['image'])
             and re.fullmatch('[0-9a-f]{40}',r['revision']) and r['run'].isdigit(),'PLATFORM_IMAGE_FORMAT')
        r['services']=ROSTER[key]
    need(images['zoebuild']['image']==schema.IMAGE and all(
        images[replacement.SCOPE[n][2]]['image']==replacement.reference(n)
        for n in replacement.ORDER),'PLATFORM_PEER_IMAGE_DRIFT')
    source=schema.inventory(root)
    schema.canonical_grants(root)
    directory=root/'zoe-infra/hosts/zoebuild/production/deployment'
    controller={str(p.relative_to(root)):sha(p.read_bytes())
                for d in [directory,root/'zoe-infra/production']
                for p in d.glob('*.py') if not p.name.endswith('_test.py')}
    need(len(controller)>1,'PLATFORM_CONTROLLER_SCOPE')
    return dict(schema=1,branch='main',revision=schema.RELEASE,images=images,
                controller_sha256=digest(controller),
                ai=dict(required=CAPABILITIES,clientFlags=AI_FLAGS,geminiConsumers=['zoeai','media'],
                        billingMount=BILLING_TARGET,requiresFundedJobs=True),
                dynamicReviews=['storage-review.json','storage-reconciliation.json',
                                'signer-request.json','signer-drain.json','hosting-open.json','hosting-evidence'],
                qualificationLanes=sorted(LANES),
                inventory=INVENTORY,phases=list(PHASES),protectedInputs=list(INPUTS),
                database=dict(system=database.SYSTEM,major=17,baseline=203,total=len(source),
                    pending={k:v for k,v in source.items() if k>=schema.FIRST},
                    checksum=schema.INVENTORY_SHA,grants=schema.GRANTS,
                    aiPreflight=schema.AI_PREFLIGHT_SHA,
                    adoption=sha((root/'scripts/zoestorage/inventory.sql').read_bytes())),
                payment={'platform_generation':2,'merchant_generation':2,'system_id':database.SYSTEM},
                retain=['existing published runtimes','hosted renewal','private Payment edge',
                        'customer previews','Mail engines','completed Mail release job'],
                learningAdmin='only when enrolled',reclamation=False)


def bind_storage(doc, release):
    plan=storage.proposal(ai_profile(doc),{})
    cfg=plan['target']['config']
    need(plan['intent']=='activate' and cfg.get('firstAIEnrollment') is True and cfg['mail']
         and cfg['cluster']==database.SYSTEM and cfg.get('hostingCandidate') and not cfg['qualification'],
         'PLATFORM_FIRST_ENROLLMENT_SCOPE')
    for group in storage.groups(plan['target']):
        project=group['spec']['name']
        product='zoemail' if project.startswith('zoemail-') else 'zoebuild' if project=='zoebuild-web' else project
        pin=release['images'][product]
        need((group['ref'],group['revision'])==(pin['image'],pin['revision']),'PLATFORM_STORAGE_IMAGE:'+project)
        if product in ('zoestorage','zoehosting'):
            proof=cfg['candidate' if product=='zoestorage' else 'hostingCandidate']
            need(str(proof['run'])==pin['run'],'PLATFORM_CI_RUN:'+project)
    return plan


def peer(data,release):
    m,cfg=data['manifest'],data['release']
    scope=routine.routine_scope(m,cfg,data['prepared'],data['tool_sha256'])
    need(data['role']=='web' and data['scope']==scope and data['schema']==1
         and data['mutation_authorized'] is False and cfg['release']==release['revision']
         and cfg['runner']==release['images']['runner']['image']
         and cfg['app']==schema.IMAGE and not cfg.get('migration_plan')
         and cfg['runtime_policy'].get('coordinated_release') is True
         and cfg['runtime_policy'].get('ingress_signer_image')==release['images']['ingress-signer']['image']
         and cfg['runtime_policy'].get('shared_web',{}).get('image')==release['images']['web']['image']
         and not cfg.get('hosting_plan') and cfg.get('runtime_policy',{}).get('retain_published_runtimes') is True,
         'PLATFORM_RUNNER_AUTHORIZATION_SCOPE')
    routine.routine_approval(scope,cfg)
    return scope


LANES={'docker','recovery','provider','conservation','cross-service','infra'}


def qualify(review, release, binding):
    # Each reviewed artifact is read separately by the host. Fixture reports,
    # a manifest hash alone and an activation command cannot qualify a release.
    lanes=LANES
    need(set(review)=={'release','binding','evidence'} and review['release']==digest(release)
         and review['binding']==binding and set(review['evidence'])==lanes
         and len(set(review['evidence'].values()))==len(lanes)
         and all(re.fullmatch(storage.HEX,v) for v in review['evidence'].values()),
         'PLATFORM_QUALIFICATION_SCOPE')
