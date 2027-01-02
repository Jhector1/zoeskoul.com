"""Private one-shot reconciliation. Run under a timer using a dedicated libpq service."""
import base64
import fcntl
import sys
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

def publish(root,route):
    if not re.fullmatch('[0-9a-f]{32}',route):
        raise ValueError('invalid route')
    directory=root/route
    if directory.is_symlink() or not (directory/'prepared').is_file():
        return False
    business=sql(f"SELECT public.mail_active_runtime('{route}')")
    if not business or hashlib.sha256(business.encode()).hexdigest()[:32]!=route:
        return False
    os.replace(directory/'prepared',directory/'active')
    return True

def step(root,prepare,admit=None):
    # Serialize the capacity measurement with reservation and peer creation.
    with (root/'activation.lock').open('a') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX)
        for directory in root.glob('*/prepared'):
            if re.fullmatch('[0-9a-f]{32}',directory.parent.name):
                publish(root,directory.parent.name)
        return claim(root,prepare,admit)

def claim(root,prepare,admit):
    row=sql('SELECT * FROM public.mail_claim_activation()')
    if not row:
        return False
    business,token=row.split('|')
    if not re.fullmatch(r'mail-[A-Za-z0-9_-]{1,123}',business) or not re.fullmatch(r'[a-f0-9-]{36}',token):
        raise ValueError("invalid claim")
    route=hashlib.sha256(business.encode()).hexdigest()[:32]
    if admit:
        try:
            admit(route,business)
        except (ValueError,OSError,subprocess.SubprocessError):
            if sql(f"SELECT public.mail_defer_activation('{business}','{token}')")!='t':
                raise ValueError('stale deferral')
            return False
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
    if admit and not publish(root,route):
        raise ValueError('activation marker pending')
    return True

def refresh_peer(root,invoke):
    # Round robin also repairs quiet peers independently of mailbox activity.
    cursor=root/'last-reconciled'
    after=cursor.read_text() if cursor.exists() else ''
    routes=sorted(d.parent.name for d in root.glob('*/active') if re.fullmatch('[0-9a-f]{32}',d.parent.name))
    if not routes:
        return
    route=next((r for r in routes if r>after),routes[0])
    cursor.write_text(route)
    invoke('reconcile',route,'private')

def runtime(operation,route,business):
    subprocess.run(['/usr/local/libexec/zoemail-runtime',operation,route,business],env={'PATH':'/usr/local/bin:/usr/bin:/bin'},
                   stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=90,check=True)

if __name__=='__main__':
    try:
        if os.environ.get('PGSERVICE')!='zoemail_activation' or os.environ.get('PGUSER')!='zoemail_activation':
            raise ValueError()
        if sql("SELECT session_user,current_database(),system_identifier FROM pg_control_system()")!='zoemail_activation|zoeskoul|'+os.environ['ZOEMAIL_DB_SYSTEM_ID']:
            raise ValueError()
        root=Path('/var/lib/zoemail/credentials')
        if len(sys.argv)==3 and sys.argv[1]=='adopt' and re.fullmatch('[0-9a-f]{32}',sys.argv[2]):
            route=sys.argv[2]
            with (root/'activation.lock').open('a') as lock:
                fcntl.flock(lock,fcntl.LOCK_EX)
                if not sql(f"SELECT public.mail_active_runtime('{route}')"):
                    raise ValueError()
                runtime('adopt',route,'private')
                if not publish(root,route):
                    raise ValueError()
        elif sys.argv[1:]:
            if len(sys.argv)!=3 or sys.argv[1]!='retry' or not re.fullmatch('mail-[A-Za-z0-9_-]{1,123}',sys.argv[2]):
                raise ValueError()
            b=sys.argv[2]
            if sql(f"SELECT public.mail_retry_activation('{b}')")!='t':
                raise ValueError()
        else:
            step(root,lambda *a: runtime('prepare',*a),lambda *a: runtime('capacity',*a))
            refresh_peer(root,runtime)
    except Exception:
        raise SystemExit("Mail setup deferred")
