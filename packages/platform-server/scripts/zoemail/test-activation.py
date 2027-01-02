import concurrent.futures
import os
from time import perf_counter
from pathlib import Path
import subprocess
from activation import step, sql, publish

assert sql('SELECT current_database(),session_user,inet_server_addr() IS NULL')=='zoe_fresh_mail_test|fixture|t'
root=Path(os.environ['PGHOST'])
sql("""CREATE ROLE zoemail_directory LOGIN; CREATE ROLE zoemail_activation LOGIN; CREATE ROLE activation_fixture LOGIN;
GRANT EXECUTE ON FUNCTION public.mail_claim_activation(),public.mail_finish_activation(text,uuid,text,boolean) TO activation_fixture;
CREATE ROLE gateway_fixture LOGIN;
GRANT EXECUTE ON FUNCTION public.mail_request_workspace(text,uuid,text,text) TO gateway_fixture;""")
subprocess.run(["psql","-Xqw","-v","web_login=gateway_fixture","-v","build_login=gateway_fixture","-f",str(Path(__file__).with_name('directory-grants.sql'))],check=True)
def request(user,project='NULL',selected='NULL'):
    return sql(f"""SET SESSION AUTHORIZATION gateway_fixture;
    SELECT * FROM public.mail_request_workspace('{user}','{epochs[user]}',{project},{selected})""")
epochs={}
for u in ['alpha','beta']:
    epochs[u]=sql('SELECT gen_random_uuid()')
    sql(f"""INSERT INTO "User"(id,"updatedAt") VALUES ('{u}',now());
    INSERT INTO "Account"(id,"userId",type,provider,"providerAccountId") VALUES ('{u}','{u}','oauth','keycloak','{u}');
    INSERT INTO "ZoeBuildGenerationAccountAuthority"("userId",epoch) VALUES ('{u}','{epochs[u]}');
    INSERT INTO "CodeProject"(id,"ownerId",title,language,workspace,"updatedAt") VALUES ('{u}','{u}','test','typescript','{{}}',now());
    INSERT INTO "BuildProject"(id,"codeProjectId","updatedAt") VALUES ('{u}','{u}',now());""")
    assert request(u)=='MAIL_SUBSCRIPTION_REQUIRED|'
    sql(f"""INSERT INTO "PlatformResourceAccount"("userId",resource,"meteredAt","updatedAt")
    SELECT '{u}',k::"PlatformResourceKey",now(),now() FROM unnest(ARRAY['mail_v1_storage_bytes','mail_v1_mailboxes']) k;
    INSERT INTO "PlatformResourceGrant"(id,"businessId","userId",resource,"sourceKey",units,"startsAt","endsAt")
    SELECT gen_random_uuid()::text,'mail-{u}','{u}',resource,'{u}'||resource::text,1,now(),now()+interval '1 day'
    FROM "PlatformResourceAccount" WHERE "userId"='{u}';""")
    with concurrent.futures.ThreadPoolExecutor(6) as pool:
        assert set(pool.map(request,[u]*12))=={'MAIL_PROVISIONING|'}
assert sql('SELECT count(*) FROM "MailActivation"')=='2'
print('concurrent admission PASS')
def prepare(route,b):
    login='zoe_mail_tenant_'+route
    env=dict(os.environ,PGUSER=login,PGHOST='127.0.0.1',PGPASSWORD=(root/route/'database').read_text())
    assert subprocess.check_output(['psql','-XAtwc',"""SELECT row_security_active('"MailTenant"') AND (SELECT system_identifier>0 FROM pg_control_system())
    AND row_security_active('"MailBox"') AND has_function_privilege('public.mail_storage_issue(text,text,text,text,text,integer,text)','EXECUTE'),
    count(*) FROM "MailTenant" """],env=env,text=True).strip()=='t|0'
os.environ['PGUSER']='zoemail_activation'
def exhausted(*args):
    raise ValueError('capacity')
assert not step(root,prepare,exhausted)
assert not list(root.glob('*/database'))
os.environ['PGUSER']='fixture'
assert sql("""SELECT count(*) FROM "MailActivation" WHERE attempts=0 AND state='pending'""")=='2'
sql("""UPDATE "MailActivation" SET due=now()-interval '1 second',state='starting',lease=gen_random_uuid(),attempts=6 WHERE business='mail-alpha'""")
sql("""UPDATE "MailActivation" SET due=now()+interval '10 minutes' WHERE business='mail-beta'""")
os.environ['PGUSER']='zoemail_activation'
assert not step(root,prepare)
with concurrent.futures.ThreadPoolExecutor(4) as pool:
    assert sorted(pool.map(lambda _:sql("SELECT public.mail_retry_activation('mail-alpha')"),range(4)))==['f','f','f','t']
assert sql("SELECT public.mail_retry_activation('mail-alpha')")=='f'
print('capacity exhaustion, no credential growth, six-attempt repair and concurrent retry PASS')
try:
    step(root,lambda *_: (_ for _ in ()).throw(InterruptedError()))
    raise AssertionError()
except InterruptedError:
    pass
os.environ['PGUSER']='fixture'
old=sql("""UPDATE "MailActivation" SET due=now()-interval '1 minute' WHERE state='starting' RETURNING business,lease""").split('|')
sql("""UPDATE "MailActivation" SET due=now() WHERE business='mail-beta'""")
os.environ['PGUSER']='zoemail_activation'
def staged(route,b):
    prepare(route,b)
    (root/route/'prepared').write_text('synthetic')
    assert not publish(root,route) and not (root/route/'active').exists()
started=perf_counter()
assert step(root,staged,lambda *_:True)
print(f"METRIC provisioning with role and readiness, synthetic publication {(perf_counter()-started)*1000:.1f} ms")
active=next(root.glob("*/active"))
active.rename(active.with_name('prepared')) # crash immediately after durable commit
started=perf_counter()
assert step(root,staged,lambda *_:True)
print(f"METRIC provisioning with role and readiness, synthetic publication {(perf_counter()-started)*1000:.1f} ms")
assert active.is_file() and len(list(root.glob('*/active')))==2
assert not step(root,prepare)
assert sql("SELECT public.mail_retry_activation('mail-alpha')")=='f'
print('no scheduling before commit and restart repairs interrupted publication PASS')
assert sql(f"SELECT public.mail_finish_activation('{old[0]}','{old[1]}','',true)")=='f'
os.environ['PGUSER']='fixture'
a=request('alpha',"'alpha'")
b=request('beta',"'beta'")
assert sql("SELECT public.mail_project_route('alpha')")==a.split('|')[1]
assert sql("SELECT public.mail_directory_active('alpha','"+epochs['alpha']+"')")=='t'
assert a.startswith('ready|') and b.startswith('ready|') and a!=b
assert request('beta',"'alpha'")=='MAIL_DENIED|'
assert request('beta','NULL',"'mail-alpha'")=='MAIL_DENIED|'
assert sql('SELECT count(*) FROM "MailTenant" WHERE enabled')=='2'
for user,route in [('alpha',a[6:]),('beta',b[6:])]:
    login='zoe_mail_tenant_'+route
    assert sql(f"""SET SESSION AUTHORIZATION {login};
    INSERT INTO "MailBox"("tenantId",id,"userId",email,provider,imap,smtp,port,"saveSent",health)
    VALUES ('mail-{user}',gen_random_uuid(),'{user}','{user}@example.org','generic','mail.example.org','mail.example.org',465,false,'disconnected');
    SELECT count(*) FROM "MailBox";""")=='1'
for user,route,other in [('alpha',a[6:],'beta'),('beta',b[6:],'alpha')]:
    login='zoe_mail_tenant_'+route
    assert sql(f"""SET SESSION AUTHORIZATION {login};
    SELECT count(*),min(email) FROM "MailBox";
    WITH changed AS (UPDATE "MailBox" SET signature='foreign' WHERE "tenantId"='mail-{other}' RETURNING id)
      SELECT count(*) FROM changed;
    SELECT count(*) FROM public.mail_context('mail-{other}','{other}');
    SELECT public.mail_storage_issue('mail-{other}','foreign','no','message',repeat('a',64),1,'read') IS NULL;
    SELECT has_function_privilege('public.mail_claim_activation()','execute');""")==f"1|{user}@example.org\n0\n0\nt\nf"
    try:
        sql(f"""SET SESSION AUTHORIZATION {login};
        INSERT INTO "MailBox"("tenantId",id,"userId",email,provider,imap,smtp,port,"saveSent",health)
        VALUES ('mail-{other}',gen_random_uuid(),'{user}','bad@example.org','generic','mail.example.org','mail.example.org',465,false,'disconnected')""")
        raise AssertionError("foreign insert")
    except subprocess.CalledProcessError as e:
        assert "row-level security" in e.stderr
print('two newly provisioned mailbox identities, RLS reads/inserts/updates, foreign storage grants and separation of duties PASS')
sql("""INSERT INTO "PlatformBusinessMember"("businessId","userId",role) VALUES ('mail-alpha','beta','member');
INSERT INTO "PlatformBusinessPermission"("businessId","userId",kind,"resourceId",permission)
VALUES ('mail-alpha','beta','workspace','mail-alpha','mail.open');""")
assert request('beta','NULL',"'mail-alpha'")==a
sql("""UPDATE "PlatformBusinessMember" SET "revokedAt"=now() WHERE "businessId"='mail-alpha' AND "userId"='beta'""")
assert request('beta','NULL',"'mail-alpha'")=='MAIL_DENIED|'
sql("""UPDATE "CodeProject" SET "archivedAt"=now() WHERE id='alpha'""")
assert request('alpha',"'alpha'")=='MAIL_DENIED|'
sql("""UPDATE "CodeProject" SET "archivedAt"=NULL WHERE id='alpha'""")
print('collaborator admission, revocation and archived project PASS')
print('crash recovery, restricted SCRAM logins, stale lease and project substitution PASS')
sql("""UPDATE "PlatformResourceGrant" SET "revokedAt"=now() WHERE "userId"='alpha'""")
assert request('alpha')=='MAIL_SUBSCRIPTION_REQUIRED|'
sql("""UPDATE "PlatformResourceGrant" SET "revokedAt"=NULL WHERE "userId"='alpha'""")
assert request('alpha')==a
sql("""UPDATE "CodeProject" SET "ownerId"='beta' WHERE id='alpha'""")
assert sql("SELECT public.mail_project_route('alpha')")==""
assert all(request(u,"'alpha'")=='MAIL_DENIED|' for u in epochs)
sql("""UPDATE "ZoeBuildGenerationAccountAuthority" SET epoch=gen_random_uuid() WHERE "userId"='beta'""")
assert request('beta')=='MAIL_DENIED|'
print('subscription suspension, reactivation, transfer and epoch revocation PASS')
