#!/usr/bin/env python3
"""Local ingress recovery only. Existing ZoeBuild launcher owns reverse tunnel recovery."""
import datetime as dt
import fcntl
import json
import os
import pathlib
import plistlib
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import time

HOME = pathlib.Path.home()
ROOT = HOME / 'Documents/NextJSProject/zoeskoul-web-infra'
SCRIPT = ROOT / 'scripts/zoeskoul-local-tunnel-recovery.py'
APP = ROOT / 'apps/zoebuild'
DIR = HOME / '.zoeskoul/health'
LABEL = 'com.zoeskoul.local-tunnel-recovery'
AGENT = HOME / 'Library/LaunchAgents' / (LABEL + '.plist')
LOG = HOME / '.zoeskoul/logs/local-tunnel-recovery'
STATES = {'delegated-to-launcher','ingress-healthy','listener-review','vm-unavailable','guest-ingress-unavailable','restored','helper-failed','local-contract-refused','inspection-unavailable'}
SSH = ['/usr/bin/ssh','-n','-T','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ConnectTimeout=5','-o','ControlMaster=no','-o','ControlPath=none','-o','ClearAllForwardings=yes','-o','ServerAliveInterval=5','-o','ServerAliveCountMax=2']

def need(ok, code):
    if not ok: raise RuntimeError(code)

def run(args, timeout=10, cwd=None):
    try:
        p = subprocess.run([str(a) for a in args], cwd=cwd, stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=timeout)
        return p.returncode, p.stdout, p.stderr
    except (OSError, subprocess.TimeoutExpired): return -1, '', ''

def private_dir(path):
    path.mkdir(parents=True, exist_ok=True, mode=0o700)
    st = path.lstat()
    need(stat.S_ISDIR(st.st_mode) and st.st_uid == os.getuid() and not st.st_mode & 0o077, 'UNSAFE_PRIVATE_DIRECTORY')

def private_file(path):
    st = path.lstat()
    return stat.S_ISREG(st.st_mode) and st.st_uid == os.getuid() and not st.st_mode & 0o077

def port_state(port):
    rc, out, err = run(['/usr/sbin/lsof','-nP',f'-iTCP:{port}','-sTCP:LISTEN','-Fpc'], 6)
    if rc == 1 and not out.strip() and not err.strip(): return 'absent'
    if rc == 0 and re.search(r'^p\d+$',out,re.M) and not err.strip(): return 'occupied'
    return 'unknown'

def host_health():
    rc, out, _ = run(['/usr/bin/curl','--noproxy','*','--connect-timeout','2','--max-time','5','-sS','-o','/dev/null','-H','Host: runner.localhost:8080','-w','%{http_code}','http://127.0.0.1:8080/healthz'], 7)
    return rc == 0 and out == '200'

def canonical():
    if sys.platform != 'darwin' or os.getuid() == 0 or os.environ.get('NODE_ENV') == 'production': return False
    if pathlib.Path(__file__).resolve() != SCRIPT.resolve() or not (ROOT / '.git').is_dir(): return False
    rc, out, _ = run(['/usr/bin/git','-C',ROOT,'branch','--show-current'], 5)
    return rc == 0 and out.strip() == 'main' and (APP/'scripts/zoebuild-runner-tunnel-ensure.mjs').is_file() and (ROOT/'scripts/run-with-shared-env.mjs').is_file()

def guest_state():
    rc, text, _ = run(SSH+['-G','zoeskoul-dev'], 6)
    fields = dict(line.split(None,1) for line in text.splitlines() if len(line.split(None,1)) == 2)
    if rc != 0 or (fields.get('hostname'),fields.get('port'),fields.get('user')) != ('127.0.0.1','2222','jean'): return 'local-contract-refused'
    # Identity and local ingress only. Never invoke Docker or modify guest state.
    command = 'test "$(hostname)|$(id -un)" = "jean-VirtualBox|jean" || exit 42; printf "verified\\n"; curl --noproxy "*" --connect-timeout 2 --max-time 5 -sS -o /dev/null -H "Host: runner.localhost" -w "%{http_code}" http://127.0.0.1/healthz'
    rc, text, _ = run(SSH+['zoeskoul-dev',command], 15)
    if rc == 42: return 'local-contract-refused'
    if not text.startswith('verified\n'): return 'vm-unavailable'
    return 'ready' if rc == 0 and text == 'verified\n200' else 'guest-ingress-unavailable'

def decide(app, ingress, healthy):
    if app == 'unknown' or ingress == 'unknown': return 'inspection-unavailable'
    if app == 'occupied': return 'delegated-to-launcher'
    if ingress == 'occupied': return 'ingress-healthy' if healthy else 'listener-review'
    return 'inspect-guest'

def tick(node):
    if not canonical(): return 'local-contract-refused'
    app, ingress = port_state(3004), port_state(8080)
    action = decide(app, ingress, host_health() if ingress == 'occupied' else False)
    if action != 'inspect-guest': return action
    guest = guest_state()
    if guest != 'ready': return guest
    # Recheck immediately before calling the canonical helper. Its own listener
    # checks and SSH ExitOnForwardFailure protect against concurrent startup.
    app, ingress = port_state(3004), port_state(8080)
    action = decide(app, ingress, host_health() if ingress == 'occupied' else False)
    if action != 'inspect-guest': return action
    rc, out, _ = run([node, ROOT/'scripts/run-with-shared-env.mjs',node,'scripts/zoebuild-runner-tunnel-ensure.mjs','--prepare'], 65, APP)
    lines = set(out.splitlines())
    if rc == 0 and host_health():
        if 'RUNNER_TUNNEL_8080=RESTORED_AND_HTTP_RESPONDING' in lines: return 'restored'
        if 'RUNNER_TUNNEL_8080=REUSED_HEALTHY_EXISTING' in lines: return 'ingress-healthy'
    return 'helper-failed'

def publish(status):
    need(status in STATES,'INVALID_STATUS')
    fd, tmp = tempfile.mkstemp(prefix='.tunnel-recovery-',dir=DIR)
    try:
        with os.fdopen(fd,'w') as f:
            json.dump({'environment':'local-development','observedAt':dt.datetime.now(dt.timezone.utc).isoformat(),'status':status},f)
            f.write('\n'); f.flush(); os.fsync(f.fileno())
        os.replace(tmp,DIR/'tunnel-recovery.json')
    finally:
        if os.path.exists(tmp): os.unlink(tmp)

def watch(node):
    need(canonical(),'LOCAL_CONTRACT_REFUSED')
    os.umask(0o077); private_dir(DIR)
    fd = os.open(DIR/'tunnel-recovery.lock',os.O_CREAT|os.O_RDWR|os.O_NOFOLLOW,0o600)
    with os.fdopen(fd,'w') as lock:
        st=os.fstat(lock.fileno()); need(stat.S_ISREG(st.st_mode) and st.st_uid==os.getuid() and not st.st_mode&0o077,'UNSAFE_LOCK')
        try: fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        except BlockingIOError: raise RuntimeError('SUPERVISOR_ALREADY_RUNNING')
        last=None
        while True:
            status=tick(node); publish(status)
            if status!=last:
                print('TUNNEL_RECOVERY_STATUS='+status,flush=True); last=status
            time.sleep(60)

def config(python,node):
    path=':'.join(dict.fromkeys([str(node.parent),str(python.parent),'/usr/bin','/bin','/usr/sbin','/sbin','/usr/local/bin','/opt/homebrew/bin']))
    return {'Label':LABEL,'ProgramArguments':[str(python),'-B',str(SCRIPT),'--watch',str(node)],'WorkingDirectory':str(ROOT),'RunAtLoad':True,'KeepAlive':True,'ThrottleInterval':60,'EnvironmentVariables':{'PATH':path},'StandardOutPath':str(LOG/'recovery.log'),'StandardErrorPath':str(LOG/'recovery.err.log'),'Umask':63}

def install():
    need(canonical(),'LOCAL_CONTRACT_REFUSED')
    os.umask(0o077); private_dir(DIR); private_dir(LOG)
    found=shutil.which('node'); need(found is not None,'NODE_REQUIRED')
    node=pathlib.Path(found).resolve(); python=pathlib.Path(sys.executable).resolve()
    rc,out,_=run([node,'-p','typeof process.loadEnvFile'],5); need(rc==0 and out.strip()=='function','NODE_ENV_FILE_SUPPORT_REQUIRED')
    for name in ('recovery.log','recovery.err.log'):
        p=LOG/name
        if p.exists() or p.is_symlink(): need(private_file(p),'UNSAFE_LOG_FILE')
        else: os.close(os.open(p,os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o600))
    AGENT.parent.mkdir(parents=True,exist_ok=True)
    expected=config(python,node); domain=f'gui/{os.getuid()}'; target=domain+'/'+LABEL
    rc,_,_=run(['/bin/launchctl','print',domain]); need(rc==0,'GUI_DOMAIN_UNAVAILABLE')
    if AGENT.exists() or AGENT.is_symlink(): need(private_file(AGENT) and plistlib.loads(AGENT.read_bytes())==expected,'EXISTING_AGENT_REVIEW_REQUIRED')
    else:
        fd,tmp=tempfile.mkstemp(prefix='.tunnel-recovery-',dir=AGENT.parent)
        try:
            with os.fdopen(fd,'wb') as f: plistlib.dump(expected,f)
            need(run(['/usr/bin/plutil','-lint',tmp])[0]==0,'PLIST_INVALID')
            os.link(tmp,AGENT)
        finally: os.unlink(tmp)
    rc,out,_=run(['/bin/launchctl','print',target]); started=time.time()
    if rc==0: need(str(AGENT) in out and str(SCRIPT) in out,'UNEXPECTED_LOADED_AGENT')
    else: need(run(['/bin/launchctl','bootstrap',domain,AGENT],30)[0]==0,'BOOTSTRAP_FAILED')
    # Wait for a new independent observation; no need to force an outage.
    for _ in range(150):
        p=DIR/'tunnel-recovery.json'
        if p.is_file() and private_file(p) and p.stat().st_mtime>=started:
            data=json.loads(p.read_text()); need(data.get('status') in STATES,'INVALID_STATUS')
            print('LIVE_SUPERVISOR_OBSERVATION='+data['status']); break
        time.sleep(1)
    else: raise RuntimeError('FRESH_SUPERVISOR_OBSERVATION_NOT_CONFIRMED')
    need(run(['/bin/launchctl','print',target])[0]==0,'AGENT_NOT_LOADED')
    print('HEALTH2E3_SUPERVISOR_INSTALL=PASS')

def selftest():
    assert decide('occupied','absent',False)=='delegated-to-launcher'
    assert decide('absent','occupied',False)=='listener-review'
    assert decide('absent','occupied',True)=='ingress-healthy'
    assert decide('unknown','absent',False)=='inspection-unavailable'
    assert decide('absent','unknown',False)=='inspection-unavailable'
    assert decide('absent','absent',False)=='inspect-guest'
    from unittest.mock import patch
    module=sys.modules[__name__]
    for app, ingress, healthy, expected in [('occupied','absent',False,'delegated-to-launcher'),('absent','occupied',False,'listener-review'),('unknown','absent',False,'inspection-unavailable')]:
        with patch.object(module,'canonical',return_value=True), patch.object(module,'port_state',side_effect=[app,ingress]), patch.object(module,'host_health',return_value=healthy), patch.object(module,'guest_state') as guest, patch.object(module,'run') as helper:
            assert tick('/node')==expected; guest.assert_not_called(); helper.assert_not_called()
    for guest_result in ('local-contract-refused','vm-unavailable','guest-ingress-unavailable'):
        with patch.object(module,'canonical',return_value=True), patch.object(module,'port_state',return_value='absent'), patch.object(module,'guest_state',return_value=guest_result), patch.object(module,'run') as helper:
            assert tick('/node')==guest_result; helper.assert_not_called()
    with patch.object(module,'canonical',return_value=True), patch.object(module,'port_state',side_effect=['absent','absent','occupied','absent']), patch.object(module,'guest_state',return_value='ready'), patch.object(module,'run') as helper:
        assert tick('/node')=='delegated-to-launcher'; helper.assert_not_called()
    with patch.object(module,'canonical',return_value=True), patch.object(module,'port_state',return_value='absent'), patch.object(module,'guest_state',return_value='ready'), patch.object(module,'host_health',return_value=True), patch.object(module,'run',return_value=(0,'RUNNER_TUNNEL_8080=RESTORED_AND_HTTP_RESPONDING\n','')) as helper:
        assert tick('/node')=='restored'; helper.assert_called_once()
    with patch.object(module,'canonical',return_value=True), patch.object(module,'port_state',return_value='absent'), patch.object(module,'guest_state',return_value='ready'), patch.object(module,'host_health',return_value=False), patch.object(module,'run',return_value=(0,'RUNNER_TUNNEL_8080=RESTORED_AND_HTTP_RESPONDING\n','')):
        assert tick('/node')=='helper-failed'
    p=config(pathlib.Path('/usr/bin/python3'),pathlib.Path('/usr/local/bin/node'))
    assert plistlib.loads(plistlib.dumps(p))==p and p['KeepAlive'] and p['Umask']==63
    print('HEALTH2E3_RECOVERY_SELF_TEST=PASS')

if __name__=='__main__':
    try:
        if sys.argv[1:]==['--self-test']: selftest()
        elif sys.argv[1:]==['--install']: install()
        elif len(sys.argv)==3 and sys.argv[1]=='--watch': watch(pathlib.Path(sys.argv[2]))
        else: raise RuntimeError('USE_SELF_TEST_OR_INSTALL')
    except (RuntimeError,OSError,ValueError) as e:
        # Never emit arbitrary subprocess output or exception contents.
        print('HEALTH2E3_BLOCKED='+ (str(e) if isinstance(e,RuntimeError) else type(e).__name__),file=sys.stderr); sys.exit(1)
