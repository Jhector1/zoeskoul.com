"""Bounded, read-only Runner outcome inspection. Never emit raw logs."""
import datetime as dt
import json
import os
import re
import socket
import subprocess
import sys

MARKER="[ZOE-DB-RUNTIME-OUTCOME]"
UUID=r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"
ID=rf"(?:{UUID}|[0-9a-f]{{64}})"
STAGES={"configuration","startup","ssr","browser","shutdown","artifact","cleanup"}
OUTCOMES={"failed","browser-passed","passed"}
REASONS={"runtime-stage-failed","runtime-binding-failed","runtime-attach-failed","runtime-container-create-failed","browser-rejected","browser-mutation-unverified","browser-unavailable","runtime-lease-revoked"}
DIAGNOSTICS={"BROWSER_FUNCTIONAL_STEP_FAILED","BROWSER_RENDERER_BUSY","BROWSER_RENDERER_UNAVAILABLE","BROWSER_VERIFICATION_DEADLINE"}
FIELDS={"runId","attemptId","outcome","stage","reason","browserDiagnostic","failedStep","browserSteps"}

def window(start,end):
    def parse(v):
        if not re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z",v):
            raise ValueError("OUTCOME_TIME_FORMAT")
        return dt.datetime.strptime(v,"%Y-%m-%dT%H:%M:%SZ")
    if not dt.timedelta(0)<parse(end)-parse(start)<=dt.timedelta(minutes=30):
        raise ValueError("OUTCOME_TIME_WINDOW")

def parse_records(raw):
    rows=[]
    active=None
    for line in raw.splitlines():
        match=re.fullmatch(r"(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z) (.*)",line)
        if not match:
            active=None
            continue
        timestamp,body=match.groups()
        if body==MARKER+" {":
            active=(timestamp,[])
            continue
        if active is None:continue
        if body=="}":
            timestamp,fields=active
            active=None
            record={}
            valid=True
            for field in fields:
                m=re.fullmatch(r"  ([A-Za-z]+): (?:'([A-Za-z0-9_-]+)'|(\d{1,4})),?",field)
                if not m:valid=False;break
                key,value,number=m.groups()
                if key not in FIELDS or key in record:valid=False;break
                record[key]=value if number is None else int(number)
            if not valid:continue
            if not isinstance(record.get("runId"),str) or not re.fullmatch(ID,record["runId"]):continue
            if "attemptId" in record and (not isinstance(record["attemptId"],str) or not re.fullmatch(UUID,record["attemptId"])):continue
            if record.get("stage") not in STAGES or record.get("outcome") not in OUTCOMES:continue
            if "reason" in record and record["reason"] not in REASONS:continue
            if record.get("outcome")=="failed" and "reason" not in record:continue
            if "browserDiagnostic" in record and record["browserDiagnostic"] not in DIAGNOSTICS:
                record["browserDiagnostic"]="OTHER_FIXED_BROWSER_DIAGNOSTIC"
            if any(type(record[k]) is not int for k in ("failedStep","browserSteps") if k in record):continue
            rows.append({"timestamp":timestamp,**record})
            continue
        if len(active[1])>=8 or len(body)>256:
            active=None
            continue
        active[1].append(body)
    return rows

def parse_resolution_records(raw):
    # Existing Runner images log only this fixed vocabulary and elapsed time.
    # Do not emit arbitrary log messages, error details or identity fields.
    pattern=re.compile(r"^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z) \[ZOE-DB-RUNTIME-RESOLVE\] \{ outcome: '(response-received|timeout|unconfirmed)', elapsedMs: (\d{1,6}) \}$")
    rows=[]
    for line in raw.splitlines():
        match=pattern.fullmatch(line)
        if match:
            timestamp,outcome,elapsed=match.groups()
            rows.append({"timestamp":timestamp,"outcome":outcome,"elapsedMs":int(elapsed)})
    return rows

def main(host,start,end,attempt):
    window(start,end)
    if os.geteuid()!=0 or socket.gethostname()!=host or not re.fullmatch(UUID,attempt):
        raise ValueError("OUTCOME_SCOPE")
    cmd=["/usr/bin/docker","--host","unix:///var/run/docker.sock","logs","--timestamps","--since",start,"--until",end,"--tail","5000","zoebuild-runner-runner-1"]
    p=subprocess.run(cmd,stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,timeout=35,check=False)
    if p.returncode or len(p.stdout)>16*1024*1024:raise ValueError("OUTCOME_LOG_UNAVAILABLE")
    raw=p.stdout.decode("utf-8","replace")
    rows=parse_records(raw)
    resolutions=parse_resolution_records(raw)
    exact=[r for r in rows if r.get("attemptId")==attempt]
    # Older image did not log attempt IDs: return time-window candidates,
    # never misrepresent them as matched to the given project.
    candidates=[r for r in rows if "attemptId" not in r]
    selected=exact or candidates
    print("RUNTIME_OUTCOME_STATUS="+json.dumps({"correlation":"exact_attempt" if exact else "time_window_only","records":selected[:50],"resolution_records":resolutions[:50],"resolution_correlation":"time_window_only","truncated":len(selected)>50 or len(resolutions)>50,"read_only":True},sort_keys=True))
if __name__=="__main__":
    try:main(*sys.argv[1:])
    except (ValueError,OSError,subprocess.SubprocessError,TypeError):
        print("RUNTIME_OUTCOME_STATUS=UNAVAILABLE READ_ONLY=YES",file=sys.stderr)
        sys.exit(1)
