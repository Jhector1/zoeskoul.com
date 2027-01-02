"""Private one-shot reconciliation. Run under a timer using a dedicated libpq service."""
import base64
import hashlib
import hmac
import os
from pathlib import Path
import re
import secrets
import stat
import subprocess
import tempfile

def scram(password):
    salt = secrets.token_bytes(16)
    key = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, 4096)
    stored = hashlib.sha256(hmac.digest(key,b"Client Key","sha256")).digest()
    server = hmac.digest(key,b"Server Key","sha256")
    a,b,c = [base64.b64encode(v).decode() for v in (salt,stored,server)]
    return f"SCRAM-SHA-256$4096:{a}${b}:{c}"

def secret(directory, name):
    path = directory / name
    if not path.exists():
        with tempfile.NamedTemporaryFile(dir=directory) as f:
            f.write(secrets.token_hex(32).encode())
            f.flush()
            os.fsync(f.fileno())
            try:
                os.link(f.name,path)
            except FileExistsError:
                pass
        fd = os.open(directory,os.O_RDONLY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_uid!=os.getuid() or info.st_mode & 0o077:
        raise ValueError("unsafe custody")
    value = path.read_text()
    if not re.fullmatch('[0-9a-f]{64}',value):
        raise ValueError("invalid credential")
    return value

def sql(query):
    # No secrets in process arguments or diagnostics. No client startup scripts.
    result=subprocess.run(['psql','-XAtqw','-v','ON_ERROR_STOP=1'],input=query,
                          text=True,capture_output=True,timeout=20,check=True)
    return result.stdout.strip()

def step(root, prepare):
    row=sql('SELECT * FROM public.mail_claim_activation()')
    if not row:
        return False
    business,token=row.split('|')
    if not re.fullmatch(r'mail-[A-Za-z0-9_-]{1,123}',business) or not re.fullmatch(r'[a-f0-9-]{36}',token):
        raise ValueError("invalid claim")
    route=hashlib.sha256(business.encode()).hexdigest()[:32]
    directory=root / route
    directory.mkdir(mode=0o700,exist_ok=True)
    for folder in [root,directory]:
        info=folder.lstat()
        if not stat.S_ISDIR(info.st_mode) or info.st_uid!=os.getuid() or info.st_mode & 0o077:
            raise ValueError("unsafe directory")
    password=secret(directory,'database')
    secret(directory,'vault-v1')
    def finish(verifier,activate):
        if sql(f"SELECT public.mail_finish_activation('{business}','{token}','{verifier}',{activate})")!='t':
            raise ValueError('stale claim')
    finish(scram(password),'false')
    prepare(route,business)
    finish('','true')
    return True

def prepare_runtime(route,business):
    subprocess.run(['/usr/local/libexec/zoemail-runtime','prepare',route,business],env={'PATH':'/usr/local/bin:/usr/bin:/bin'},
                   stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=90,check=True)

if __name__=='__main__':
    try:
        if os.environ.get('PGSERVICE')!='zoemail_activation' or os.environ.get('PGUSER')!='zoemail_activation':
            raise ValueError()
        if sql("SELECT session_user,current_database(),system_identifier FROM pg_control_system()")!='zoemail_activation|zoeskoul|'+os.environ['ZOEMAIL_DB_SYSTEM_ID']:
            raise ValueError()
        step(Path('/var/lib/zoemail/credentials'),prepare_runtime)
    except Exception:
        raise SystemExit("Mail setup deferred")
