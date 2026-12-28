"""Disposable loopback PostgreSQL only. Exercise real non-owner session identities."""
from concurrent.futures import ThreadPoolExecutor
from os import environ
from subprocess import run
from urllib.parse import urlsplit
from uuid import uuid4

u=urlsplit(environ['DATABASE_URL'])
if (u.hostname,u.username,u.path)!=('127.0.0.1','v18local','/payment_v18') or not u.password or not u.port or u.query:
    raise SystemExit('fixture required')
def sql(role,statement,error=None):
    prefix='SET SESSION AUTHORIZATION zoe_payment_'+role+';' if role else ''
    p=run(['psql','-XAtq','-v','ON_ERROR_STOP=1','-h',u.hostname,'-U',u.username,'-d','payment_v18','-p',str(u.port)],
          input=prefix+statement+';',text=True,capture_output=True,timeout=10,
          env={'PATH':environ['PATH'],'PGPASSWORD':u.password})
    if (error and (not p.returncode or error not in p.stderr)) or (not error and p.returncode):
        raise RuntimeError((role,statement,p.stderr))
    return p.stdout.strip()
cluster=sql('', 'SELECT system_identifier FROM pg_control_system()')
assert cluster==environ['PAYMENT_DB_SYSTEM_ID']
assert sql('', 'SELECT count(*) FROM "PaymentAuthority"')=='0'
def admit(side,rev,env='test',system=cluster,db='payment_v18',expected=None):
    ticket=uuid4()
    owner=sql('runtime' if side=='payment' else 'product',
        f"SELECT payment_enter('platform','{ticket}','{side}','{env}','{rev}','{system}','{db}')",expected)
    return ticket,owner
def leave(role,ticket):
    return sql(role,f"SELECT payment_leave('{ticket}')")
def switch(rev,to,error=None):
    return sql('operator',f"SELECT payment_transition('platform',{rev},'{to}','test')",error)
ticket,owner=admit('product','')
assert owner=='legacy'
switch(0,'payment','PAYMENT_FREEZE_FIRST')
assert switch(0,'frozen')=='1'
switch(1,'payment','PAYMENT_DRAIN_REQUIRED')
assert leave('runtime',ticket)=='f'
assert leave('product',ticket)=='t'
assert switch(1,'legacy')=='2'
switch(1,'frozen','PAYMENT_STALE_GENERATION')
switch(2,'payment','PAYMENT_TRANSITION_INVALID')
with ThreadPoolExecutor(max_workers=8) as pool:
    pending=list(pool.map(lambda _:admit('product','2'),range(16)))
assert all(v=='legacy' for _,v in pending)
assert switch(2,'frozen')=='3'
admit('product','2',expected='PAYMENT_FENCED')
switch(3,'payment','PAYMENT_DRAIN_REQUIRED')
for t,_ in pending[:-1]: assert leave('product',t)=='t'
last=pending[-1][0]
sql('operator',f"SELECT payment_abandon('{last}','{'b'*64}')",'PAYMENT_UNRESOLVED')
sql('',f"""UPDATE "PaymentAdmission" SET "reviewAfter"=now()-interval '10 minutes' WHERE id='{last}'""")
switch(3,'payment','PAYMENT_DRAIN_REQUIRED')
sql('operator',f"SELECT payment_abandon('{last}','bad')",'EVIDENCE_REQUIRED')
sql('operator',f"SELECT payment_abandon('{last}','{'b'*64}')")
assert switch(3,'payment')=='4'
for rev in ('','1','3','5'):admit('product',rev,expected='PAYMENT_FENCED')
admit('legacy','4',expected='PAYMENT_OWNER')
admit('payment','4',env='live',expected='PAYMENT_FENCED')
admit('payment','4',system='1',expected='PAYMENT_FENCED')
admit('payment','4',db='different',expected='PAYMENT_FENCED')
assert admit('product','4')[1]=='delegate'
for role in ('runtime','product','import'):
    sql(role,'UPDATE "PaymentAuthority" SET generation=99','permission denied')
    sql(role,"SELECT payment_transition('platform',4,'frozen','test')",'permission denied')
for role in ('operator','product'):
    sql(role,'SELECT encrypted FROM "PaymentCredential"','permission denied')
sql('product','UPDATE "Subscription" SET status=status','permission denied')
sql('runtime','UPDATE "Subscription" SET status=status','PAYMENT_WRITE_DENIED')
ticket,owner=admit('payment','4')
assert owner=='payment'
sql('runtime','UPDATE "Subscription" SET status=status WHERE false')
sql('runtime','SELECT encrypted FROM "PaymentCredential" LIMIT 0')
sql('import','SELECT encrypted FROM "PaymentCredential" LIMIT 0')
sql('import','DELETE FROM "PaymentArchive"','permission denied')
assert leave('runtime',ticket)=='t'
assert leave('runtime',ticket)=='f'
sql('runtime','UPDATE "Subscription" SET status=status WHERE false','PAYMENT_WRITE_DENIED')
sql('product',f"SELECT payment_enter('platform','{uuid4()}','payment','test','4','{cluster}','payment_v18')",'PAYMENT_ROLE')
assert sql('operator','SELECT count(*) FROM "PaymentAdmission"')=='0'
assert sql('operator','SELECT count(*) FROM "PaymentAuthorityAudit"')=='5'
merchant_ticket=uuid4()
assert sql('product',f"SELECT payment_enter('merchant','{merchant_ticket}','product','','','','')")=='legacy'
assert sql('operator',"SELECT payment_transition('merchant',0,'frozen','test')")=='1'
gate=f"SELECT payment_import_gate('test','{cluster}','payment_v18','1')"
sql('import',gate,'PAYMENT_IMPORT_FENCED')
sql('import','UPDATE "PaymentCredential" SET encrypted=encrypted WHERE false','PAYMENT_IMPORT_FENCED')
assert leave('product',merchant_ticket)=='t'
assert sql('import',gate)=='t'
sql('import',f"SELECT payment_import_gate('test','{cluster}','payment_v18','2')",'PAYMENT_IMPORT_FENCED')
sql('import','''INSERT INTO "PaymentConnection"(status) VALUES('active')''','PAYMENT_INACTIVE_ONLY')
sql('import','UPDATE "PaymentCredential" SET encrypted=encrypted WHERE false')
assert sql('operator',"SELECT payment_transition('merchant',1,'payment','test')")=='2'
sql('product',"SELECT * FROM payment_store_secret('missing','unknown')",'permission denied')
sql('runtime','SELECT * FROM "BuildSecret" LIMIT 0','permission denied')
assert sql('runtime',"SELECT count(*) FROM payment_store_secret('missing','unknown')")=='0'
sql('import','UPDATE "PaymentCredential" SET "leaseId"=NULL WHERE false','permission denied')
sql('import','UPDATE "PaymentCredential" SET encrypted=encrypted WHERE false','PAYMENT_IMPORT_FENCED')
print('AUTHORITY_AND_ROLES_PASS admissions=16 generation=4 merchant=2')
