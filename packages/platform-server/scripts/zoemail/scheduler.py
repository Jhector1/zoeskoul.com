"""Bound execution of the existing Mail lanes. No tenant data connection."""
import fcntl
import json
import os
import re
import subprocess
import time
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor

LANES=('sync','archive','dns','transactional','marketing','projection')
ROOT=Path('/var/lib/zoemail/credentials')

def due(root,now):
    candidates=[]
    for d in root.iterdir():
        if not re.fullmatch('[a-f0-9]{32}',d.name) or d.is_symlink() or not (d/'active').is_file():
            continue
        choices=[]
        most_recent=0
        for lane in LANES:
            if not (d/(lane+'.env')).is_file():
                continue
            record=d/(lane+'.schedule')
            last,failures=json.loads(record.read_text()) if record.exists() else (0,0)
            most_recent=max(most_recent,last)
            if now-last>=min(900,5*2**min(8,failures)):
                choices.append((last,lane))
        if choices:
            last,lane=min(choices)
            candidates.append((most_recent,d,lane))
    return sorted(candidates)

def save(path,now,failures):
    temp=path.with_suffix('.new')
    temp.write_text(json.dumps([now,failures]))
    os.replace(temp,path)

def schedule(root,slots,dispatch):
    if not 1<=slots<=32:
        raise ValueError('invalid slots')
    # Global upper bound across overlapping timers. Dispatch is synchronous;
    # named isolated containers prevent overlaps after a supervisor crash.
    with (root/'schedule.lock').open('a') as lock:
        try:
            fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        except BlockingIOError:
            return 0
        now=time.time()
        jobs=due(root,now)[:slots]
        def run(job):
            _,d,lane=job
            path=d/(lane+'.schedule')
            failures=json.loads(path.read_text())[1] if path.exists() else 0
            save(path,now,min(8,failures+1))
            try:
                dispatch(d.name,lane)
                save(path,now,0)
                return True
            except (OSError,subprocess.SubprocessError):
                return False
        with ThreadPoolExecutor(slots) as pool:
            results=list(pool.map(run,jobs))
        if not all(results):
            raise RuntimeError('worker cycle deferred')
        return len(results)

def launch(route,lane):
    subprocess.run(['/usr/local/libexec/zoemail-runtime','run',route,lane],
                   stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,
                   check=True,timeout=240,env={'PATH':'/usr/local/bin:/usr/bin:/bin'})

if __name__=='__main__':
    schedule(ROOT,int(os.environ['ZOEMAIL_EXECUTION_SLOTS']),launch)
