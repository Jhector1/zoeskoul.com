"""Exact post-migration recovery of a never-ready, quiesced gateway attempt.

Keep the independently enrolled SSH control closure immutable. Install only
an authenticated gateway-only derivative and reuse the existing transaction,
operator lock, forced peer key and post-migration Web tail.
"""
import hashlib,json,os,pathlib,re,stat,sys,zipfile
P=pathlib.Path
HEX=re.compile(r'[a-f0-9]{64}')
GATEWAY='production_gateway.py'
# Source pins from the reviewed original release and the corrected, live
# Python 3.10 ephemeral-bind test. Do not accept an arbitrary controller delta.
PREVIOUS_GATEWAY_SHA='ed0c6c96ef07c1fabe1b5a6f9f419a0e6e0f754278c38ef6f89328e208c8bcb0'
CORRECTED_GATEWAY_SHA='437866a7aa05d8f219c988f10fdba6daba1a5353de27a573615a99e867dcc00c'
TAIL=('forward-recovery-infra-intent','occupied-gateway-reuseport-reconciled','occupied-gateway-temporary-unit-intent')
PRIOR_FILES=('application_update_activation.py','renewal_coordinator.py','renewal_enrollment.py','renewal_gateway_transition.py','routine_forward_recovery.py')

def need(ok,code):
    if not ok:raise RuntimeError(code)
def sha(raw):return hashlib.sha256(raw).hexdigest()
def read(path,safe):
    safe(path);raw=path.read_bytes();return json.loads(raw),sha(raw)

def exact_history(current,original,events):
    need({k:v for k,v in current.items() if k!='events'}=={k:v for k,v in original.items() if k!='events'},'FORWARD_CONTAINED_JOURNAL_DRIFT')
    need(current['events'][:len(original['events'])]==original['events'] and tuple(e['event'] for e in current['events'])==tuple(events)+TAIL and all(not e['details'] for e in current['events'][-2:]),'FORWARD_CONTAINED_HISTORY')
    links=current['events'][-3]['details'];need(set(links)=={'archive_sha256','gateway_journal_sha256'} and all(HEX.fullmatch(x) for x in links.values()),'FORWARD_CONTAINED_ARCHIVE_LINKS');return links

def corrected_pins(pins,raw):
    name='controller/'+GATEWAY
    need(len(pins)==14 and pins.get(name)==PREVIOUS_GATEWAY_SHA and sha(raw)==CORRECTED_GATEWAY_SHA,'FORWARD_GATEWAY_SOURCE_REVIEW')
    return {**pins,name:CORRECTED_GATEWAY_SHA}

def previous_attempt(d,scope,original_tool,transition,co,safe,current_pin):
    # Exactly one previous recovery and one passed containment receipt. Any
    # further attempt or ambiguous active unit requires a fresh review.
    attempts=sorted(d.glob('routine-forward-recovery-*.json'));current=d/('routine-forward-recovery-'+current_pin+'.json')
    if current in attempts:
        now,_=read(current,safe);need(now['run_id']==scope['run_id'] and now['original_tool_sha256']==original_tool and now['recovery_tool_sha256']==current_pin and now['role']=='infra' and now['status'] in ('submitted','running') and now['events']==[],'FORWARD_CONTAINED_CURRENT_ATTEMPT');attempts.remove(current)
    quiesce=sorted(d.glob('routine-forward-quiesce-*.json'))
    # The current package may already have a submitted/running journal at the
    # second preflight. It is excluded only by the verified caller's own pin.
    need(len(attempts)==len(quiesce)==1,'FORWARD_CONTAINED_ATTEMPT_COUNT')
    failed,failed_sha=read(attempts[0],safe);pin=failed.get('recovery_tool_sha256','')
    need(HEX.fullmatch(pin) and attempts[0].name=='routine-forward-recovery-'+pin+'.json' and quiesce[0].name=='routine-forward-quiesce-'+pin+'.json','FORWARD_CONTAINED_ATTEMPT_PIN')
    need(failed['schema']==1 and failed['run_id']==scope['run_id'] and failed['original_tool_sha256']==original_tool and failed['role']=='infra' and failed['status']=='blocked' and failed['error']=='GATEWAY_CANDIDATE_NOT_READY' and failed['events']==[] and not co.unit_active('zoebuild-forward-infra-'+pin[:24]),'FORWARD_CONTAINED_ATTEMPT_STATE')
    receipt,receipt_sha=read(quiesce[0],safe)
    need(set(receipt)=={'schema','run_id','attempt_sha256','temporary_unit_sha256','status','time'} and receipt['schema']==1 and receipt['run_id']==scope['run_id'] and receipt['attempt_sha256']==pin and receipt['status']=='passed' and receipt['temporary_unit_sha256']==transition['temporary_unit_sha256'],'FORWARD_CONTAINED_QUIESCE_RECEIPT')
    code=d/('routine-forward-code-'+pin);safe(code,True);safe(code/'package.zip');raw=(code/'package.zip').read_bytes();need(sha(raw)==pin,'FORWARD_CONTAINED_PACKAGE_PIN')
    with zipfile.ZipFile(__import__('io').BytesIO(raw)) as z:
        need(tuple(sorted(z.namelist()))==PRIOR_FILES and set(x.name for x in code.iterdir())==set(PRIOR_FILES)|{'package.zip'},'FORWARD_CONTAINED_PACKAGE_INVENTORY')
        for name in PRIOR_FILES:safe(code/name);need((code/name).read_bytes()==z.read(name),'FORWARD_CONTAINED_PACKAGE_DRIFT')
    return {'attempt_sha256':pin,'attempt_journal_sha256':failed_sha,'quiesce_sha256':receipt_sha}

def verify_original_endpoint(tx,d,s,m,original_tool):
    import coordinator_peer as peer,pwd
    p=d/'coordinator-peer';peer.check_path(p,True);peer.check_path(p/'scope.json');need(peer.read(p/'scope.json')==s,'FORWARD_PEER_SCOPE')
    endpoint=p/'endpoint.py';peer.check_path(endpoint);path=d/('routine-code-'+original_tool)/'application_update_activation.py';tx.safe(path)
    original=("import hashlib,os,pathlib,sys\nassert os.geteuid()==0 and sys.argv[1:]==['endpoint']\n"+f"p=pathlib.Path({str(path)!r})\nassert hashlib.sha256(p.read_bytes()).hexdigest()=={sha(path.read_bytes())!r}\nos.execv('/usr/bin/python3',['/usr/bin/python3','-I','-B',str(p),'endpoint'])\n").encode()
    need(endpoint.read_bytes()==original,'FORWARD_PEER_ORIGINAL_DRIFT')
    # Reuse, never extend, the existing exact forced key and sudo rule.
    peer.check_path(p/'peer.pub');key=peer.public_key((p/'peer.pub').read_text());u=pwd.getpwnam(peer.USER);auth=P(u.pw_dir)/'.ssh/authorized_keys';peer.check_path(auth,False,(0,u.pw_uid),False)
    line=peer.authorized_line(key,m['HOSTS']['web'][0],endpoint,s['run_id']);need(line.encode() in auth.read_bytes().splitlines(keepends=True) and peer.merge_key(auth.read_bytes(),line,key,s['run_id'])==auth.read_bytes(),'FORWARD_PEER_KEY_DRIFT')
    rule=P('/etc/sudoers.d')/('zoebuild-deploy-peer-'+s['run_id'][:24]);peer.check_path(rule,private=False)
    need(rule.read_bytes()==f'{peer.USER} ALL=(root) NOPASSWD: /usr/bin/python3 -I -B {endpoint} endpoint\n'.encode(),'FORWARD_PEER_SUDO_DRIFT')
    return endpoint,original

def endpoint_bytes(path,source_sha,run_id,original_tool,recovery_tool):
    return ("import hashlib,os,pathlib,sys\nassert os.geteuid()==0 and sys.argv[1:]==['endpoint']\n"+f"p=pathlib.Path({str(path)!r})\nassert hashlib.sha256(p.read_bytes()).hexdigest()=={source_sha!r}\nos.execv('/usr/bin/python3',['/usr/bin/python3','-I','-B',str(p),{run_id!r},{original_tool!r},{recovery_tool!r},'infra','peer-endpoint'])\n").encode()

def replace_endpoint(tx,d,s,m,original_tool,recovery_tool,record):
    import coordinator_peer as peer
    endpoint,original=verify_original_endpoint(tx,d,s,m,original_tool)
    script=d/('routine-forward-code-'+recovery_tool)/'routine_forward_recovery.py';tx.safe(script)
    replacement=endpoint_bytes(script,sha(script.read_bytes()),s['run_id'],original_tool,recovery_tool)
    peer.install_exact(d/('routine-forward-peer-'+sha(original)+'.py'),original)
    record('forward-peer-recovery-intent',{'original_sha256':sha(original),'replacement_sha256':sha(replacement),'recovery_tool_sha256':recovery_tool})
    peer.atomic_bytes(endpoint,replacement,expected=sha(original));need(endpoint.read_bytes()==replacement,'FORWARD_PEER_RECOVERY_POSTCONDITION')
    record('forward-peer-recovery-installed',{'replacement_sha256':sha(replacement)})

def verify_gateway_artifacts(gateway,c,new,expected,enrolled,pins,auth_sha,d,transition,prior,assert_fenced):
    h=gateway.h;assert_fenced();p,_=gateway.a.rootless(c,'zoebuild-publish');auth=P(p.pw_dir)/'.ssh/authorized_keys'
    need(h.old_controller_pins(enrolled)==pins and gateway.owner.marker()==b'independent\n','FORWARD_CONTAINED_CONTROL_SCOPE')
    before=h.retained_platform_snapshot(c,new,additional_control=enrolled);gateway.control.retained_equal(expected,before,auth,auth_sha)
    work=d/'occupied-gateway-transition';original=(work/'original.service').read_bytes();candidate=(work/'candidate.service').read_bytes();temporary=(work/'temporary.service').read_bytes();old=P(expected['controller'])
    need((candidate,temporary)==gateway.unit_bytes(original,old,enrolled) and transition['before']==before,'FORWARD_CONTAINED_GATEWAY_ARTIFACTS')
    initial={'schema':1,'phase':'reuseport-intent','before':before,'candidate_unit_sha256':sha(candidate),'temporary_unit_sha256':sha(temporary),'old_process':transition.get('old_process'),'activation_authorized':False}
    need(prior==initial and transition=={**initial,'phase':'temporary-unit-intent','recovery_of_sha256':transition.get('recovery_of_sha256')},'FORWARD_CONTAINED_GATEWAY_HISTORY')
    h.safe_file(h.UNIT,(0,));h.safe_file(gateway.TEMP_UNIT,(0,));need(h.UNIT.read_bytes()==original and gateway.TEMP_UNIT.read_bytes()==temporary,'FORWARD_CONTAINED_UNIT_DRIFT')
    service=gateway.TEMP_SERVICE
    need(c.out(['systemctl','show',service,'-p','ActiveState','--value'])=='inactive' and c.out(['systemctl','show',service,'-p','MainPID','--value'])=='0' and c.out(['systemctl','show',service,'-p','FragmentPath','--value'])==str(gateway.TEMP_UNIT) and c.out(['systemctl','show',service,'-p','DropInPaths','--value'])=='','FORWARD_CONTAINED_TEMP_NOT_QUIESCED')
    old_process=transition['old_process'];gateway.same(c,old_process)
    import socket
    with gateway.listener(c,old_process,[old_process]) as sock:need(sock.getsockopt(socket.SOL_SOCKET,socket.SO_REUSEPORT)==1,'FORWARD_CONTAINED_REUSEPORT_STATE')
    gateway.probe(c,old_process,[old_process],new['HOSTING_DOMAIN'])
    return original,temporary,before,old_process

def closure(gateway,renewal,enrolled,pins,raw):
    newpins=corrected_pins(pins,raw);selected=renewal.controller_path(newpins)
    need(selected!=enrolled and gateway.h.old_controller_pins(enrolled)==pins,'FORWARD_GATEWAY_ENROLLED_CLOSURE')
    files={P(n).name:(enrolled/P(n).name).read_bytes() for n in pins};need(all(sha(files[P(n).name])==pin for n,pin in pins.items()),'FORWARD_GATEWAY_SOURCE_DRIFT');files[GATEWAY]=raw
    if os.path.lexists(selected):
        gateway.h.verify_controller(selected,files)
        need(stat.S_IMODE(gateway.h.safe_file(selected/gateway.control.CONTROL,(0,)).st_mode)==0o600,'FORWARD_GATEWAY_EXISTING_CONTROL_MODE')
    return selected,newpins,files
