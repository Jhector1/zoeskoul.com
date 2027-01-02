import concurrent.futures
import os
from pathlib import Path
import subprocess
from activation import step, sql

assert sql('SELECT current_database(),session_user,inet_server_addr() IS NULL')=='zoe_fresh_mail_test|fixture|t'
root=Path(os.environ['PGHOST'])
sql("""CREATE ROLE activation_fixture LOGIN;
GRANT EXECUTE ON FUNCTION public.mail_claim_activation(),public.mail_finish_activation(text,uuid,text,boolean) TO activation_fixture;
CREATE ROLE gateway_fixture LOGIN;
GRANT EXECUTE ON FUNCTION public.mail_request_workspace(text,uuid,text,text) TO gateway_fixture;""")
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
    assert subprocess.check_output(['psql','-XAtwc',"""SELECT row_security_active('"MailTenant"'),count(*) FROM "MailTenant" """],env=env,text=True).strip()=='t|0'
os.environ['PGUSER']='activation_fixture'
try:
    step(root,lambda *_: (_ for _ in ()).throw(InterruptedError()))
    raise AssertionError()
except InterruptedError:
    pass
os.environ['PGUSER']='fixture'
old=sql("""UPDATE "MailActivation" SET due=now()-interval '1 minute' WHERE state='starting' RETURNING business,lease""").split('|')
os.environ['PGUSER']='activation_fixture'
assert step(root,prepare) and step(root,prepare) and not step(root,prepare)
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
