#!/usr/bin/env python3
"""Offline explicit historical exception for the known first Mail production ledger.
No database connection, migration resolution or ledger writes.
"""
import argparse
import json
from pathlib import Path
import runpy

review=runpy.run_path(str(Path(__file__).with_name('review-inventory.py')))
HISTORICAL='20260724045456_production_hardeing'
CHECKSUM='db4cc8e5b3660dce2f1fb697d82e3a6188586c95f5ae9d5e6cc27fa58fb425ac'

def verify(rows,ledger,expected):
    if expected not in (224,228) or len(ledger)!=expected+1:
        raise ValueError('unexpected ledger count')
    rollback=[]
    applied=[]
    for record in ledger:
        if set(record)!={'name','checksum','finished','rolledBack','steps'} or type(record['finished']) is not bool or type(record['rolledBack']) is not bool or type(record['steps']) is not int:
            raise ValueError('malformed record')
        if record['rolledBack']:
            rollback.append(record)
        # Prisma resolve --applied may record zero steps. Only historical
        # baseline migrations may use that representation; the new four
        # must have executed normally. Exact checksums still apply below.
        elif record['finished'] and (record['steps']==1 or (
            record['steps']==0 and record['name'] not in review['new']
        )):
            applied.append({'name':record['name'],'checksum':record['checksum'],'state':'applied'})
        else:
            raise ValueError(f"unfinished or unexpected step count: {record['name']} finished={record['finished']} steps={record['steps']}")
    if rollback!=[dict(name=HISTORICAL,checksum=CHECKSUM,finished=False,rolledBack=True,steps=0)]:
        raise ValueError('unexpected rollback history')
    pending=review['successor'](rows,applied)
    if len(pending)!=228-expected or not any(x['name']==HISTORICAL and x['checksum']==CHECKSUM for x in applied):
        raise ValueError('unexpected target')
    return pending

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('ledger',type=Path)
    p.add_argument('--expect-count',type=int,choices=(224,228),required=True)
    a=p.parse_args()
    raw=a.ledger.read_text()
    # Accept only the known psql transaction envelope or a bare JSON array.
    lines=[line.strip() for line in raw.splitlines() if line.strip()]
    if len(lines)==3 and lines[0]=='BEGIN' and lines[2] in ('ROLLBACK','COMMIT'):
        raw=lines[1]
    ledger=json.loads(raw)
    result=verify(review['source'](),ledger,a.expect_count)
    zero_steps=sorted(r['name'] for r in ledger if r['finished'] and not r['rolledBack'] and r['steps']==0)
    print(json.dumps({'applied':a.expect_count,'historicalRollbackPreserved':True,'historicalCompletedZeroSteps':zero_steps,'pending':result}))

if __name__=='__main__':
    main()
