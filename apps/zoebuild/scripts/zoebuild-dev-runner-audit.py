#!/usr/bin/env python3
"""Read-only audit to run on the already verified development VM via SSH.
Never emit raw Docker logs, environment values, source paths or response bodies.
"""
import collections
import json
import re
import subprocess
import sys

TARGET = 'zoebuild-runner-runner-1'
DOCKER = ['docker', '--host', 'unix:///var/run/docker.sock']
STAGES = set('dependency_authorization saved_source_authority runtime_identity lease_admission capacity driver_validation recovery_journal workspace dependencies container readiness saved_source_recheck'.split())
CATEGORIES = set('source_hmr_incompatible source_authority_rejected runtime_identity_failed lease_or_reattachment capacity_rejected driver_validation_failed recovery_journal_failed workspace_failed dependencies_failed container_failed readiness_failed startup_failed'.split())
REASONS = set('invalid-key cache-root-unavailable vite-mount-target-conflict layer-in-use cache-capacity disk-headroom detached-tree-invalid detached-verity-invalid staging-failed publisher-busy publication-error'.split())
for prefix in ('source-tree-', 'detached-tree-'):
    REASONS.update(prefix + reason for reason in 'root-unavailable file-limit byte-limit unsafe-link external-hardlink unsupported-entry read-failure'.split())
LOG_CATEGORIES = set('filesystem-permission disk-space memory-exhaustion module-resolution port-in-use runtime-configuration cloudflare-initialization unclassified no-output'.split())


def field(text, name, allowed):
    m = re.search(r'\b' + name + r"\s*:\s*['\"]([a-zA-Z0-9_-]+)['\"]", text)
    return m[1] if m and m[1] in allowed else 'unknown'


def summarize(log):
    # Node's inspected objects are multiline. Partition on fixed message markers,
    # then limit each record to a small window and emit only known categories.
    log = re.sub(r'\x1b\[[0-9;]*m', '', log)
    failures = collections.Counter()
    publications = collections.Counter()
    readiness = collections.Counter()
    markers = re.compile(r'RUNNER (development preview start failed|React preview dependency layer publication|isolated TanStack readiness timed out)')
    matches = list(markers.finditer(log))
    for i, m in enumerate(matches):
        end = min(m.end()+3000, matches[i+1].start() if i+1<len(matches) else len(log))
        block = log[m.end():end]
        if m[1] == 'development preview start failed':
            failures[field(block, 'stage', STAGES) + ':' + field(block, 'category', CATEGORIES)] += 1
        elif m[1] == 'React preview dependency layer publication':
            publications[field(block, 'reason', REASONS)] += 1
        else:
            readiness[field(block, 'logCategory', LOG_CATEGORIES)] += 1
    return {'startupFailures': dict(failures), 'publicationSkipReasons': dict(publications), 'readinessLogCategories': dict(readiness)}


def run(args, seconds):
    try:
        return subprocess.run(DOCKER + args, capture_output=True, text=True, timeout=seconds, errors='replace')
    except (OSError, subprocess.TimeoutExpired):
        return None


# Same in-container authenticated endpoint used by the existing Health Center.
NODE = r'''
(async()=>{
 const p=process.env;
 if(p.RUNNER_EXECUTION_POOL!=='zoebuild'){console.log(JSON.stringify({status:'wrong-pool'}));return;}
 if(!p.RUNNER_SHARED_SECRET){console.log(JSON.stringify({status:'missing-secret'}));return;}
 const response=await fetch('http://127.0.0.1:4001/health',{headers:{'x-runner-secret':p.RUNNER_SHARED_SECRET,'x-actor-key':'operator:zoebuild-admin-readiness-v1'},redirect:'error',signal:AbortSignal.timeout(6000)});
 const out={http:response.status,status:'http-rejected'};
 if(response.ok){
   const reader=response.body.getReader();let size=0;const parts=[];
   try{for(;;){const {value,done}=await reader.read();if(done)break;size+=value.byteLength;if(size>65536){out.status='response-too-large';console.log(JSON.stringify(out));return;}parts.push(value);}}
   finally{await reader.cancel().catch(()=>{});}
   const data=JSON.parse(Buffer.concat(parts).toString('utf8'));
   if(data?.ok!==true)out.status='health-not-ok';
   else if(!data.zoebuildDeployment||typeof data.zoebuildDeployment!=='object')out.status='snapshot-missing';
   else {out.status='snapshot-valid';out.admissionOpen=data.zoebuildDeployment.admissionOpen===true;out.stale=!(Number.isSafeInteger(data.observedAt)&&data.observedAt>=Date.now()-60000&&data.observedAt<=Date.now()+10000);}
 }
 console.log(JSON.stringify(out));
})().catch(()=>console.log(JSON.stringify({status:'probe-failed'})));
'''


def main():
    if sys.argv[1:] == ['--self-test']:
        sample = "RUNNER development preview start failed { stage: 'readiness', category: 'readiness_failed', private: 'DO_NOT_PRINT' }\nRUNNER React preview dependency layer publication { reason: 'disk-headroom' }\nRUNNER isolated TanStack readiness timed out { startup: { logCategory: 'module-resolution' } }\nRUNNER React preview dependency layer publication { reason: 'DO_NOT_PRINT' }"
        result = summarize(sample)
        assert result['startupFailures'] == {'readiness:readiness_failed':1}
        assert result['publicationSkipReasons'] == {'disk-headroom':1,'unknown':1}
        assert result['readinessLogCategories'] == {'module-resolution':1}
        assert 'DO_NOT_PRINT' not in json.dumps(result)
        print('RUNNER_AUDIT_SELF_TEST=PASS')
        return
    if sys.argv[1:]:
        raise SystemExit('UNEXPECTED_ARGUMENT')
    inspect = run(['inspect','--format','{{.State.Running}}|{{range .Mounts}}{{if eq .Destination "/docker.sock"}}{{.Source}}{{end}}{{end}}',TARGET],8)
    if inspect is None or inspect.returncode or inspect.stdout.strip() != 'true|/run/user/1001/docker.sock':
        raise SystemExit('RUNNER_UID1001_UNVERIFIED')
    print('RUNNER_UID1001=PASS')
    probe=run(['exec',TARGET,'node','-e',NODE],15)
    if probe is None or probe.returncode:
        print('RUNNER_READINESS_PROBE=UNAVAILABLE')
    else:
        try:
            raw=json.loads(probe.stdout)
            allowed={'wrong-pool','missing-secret','http-rejected','response-too-large','health-not-ok','snapshot-missing','snapshot-valid','probe-failed'}
            safe={'status': raw['status'] if raw.get('status') in allowed else 'unknown'}
            for key in ('http',):
                if type(raw.get(key)) is int and 0<=raw[key]<=1000: safe[key]=raw[key]
            for key in ('stale','admissionOpen'):
                if type(raw.get(key)) is bool: safe[key]=raw[key]
            print('RUNNER_READINESS_PROBE='+json.dumps(safe,separators=(',',':')))
        except (ValueError,TypeError,KeyError,AttributeError):
            print('RUNNER_READINESS_PROBE=INVALID')
    logs=run(['logs','--since','6h','--tail','4000',TARGET],15)
    if logs is None or logs.returncode:
        print('RUNNER_LOG_AUDIT=UNAVAILABLE')
    else:
        # Docker uses stderr for warnings and stdout for info. We count only
        # known categories, not chronology across the two streams.
        print('RUNNER_LOG_AUDIT='+json.dumps(summarize(logs.stdout+'\n'+logs.stderr),separators=(',',':')))
    print('RUNNER_AUDIT_READ_ONLY=COMPLETE')


if __name__ == '__main__':
    main()
