"""Recompute the paired V1H1 diagnostics from recorded mixed workloads."""
import json
from pathlib import Path
from statistics import correlation, median

root=Path(__file__).resolve().parents[2]/'docs/zoestorage/measurements/h1'
tails={}
for label in ('checkpoint','candidate'):
    batches=[]
    tails[label]=[]
    for i in range(1,7):
        r=json.loads((root/f'{label}{i}.json').read_text())
        assert r['node']=='v23.11.0' and r['n']==len(r['batches'])==100
        assert r['checkpoint']==(label=='checkpoint')
        assert r['streams']==r['busy']==0 and (r['peak'],r['queued'])==(6,2)
        for op,count in [('ai',200),('publication',200),('part',200),('mailPut',100),('mailInventory',100)]:
            assert r['ms'][op][0]==count
        tails[label].append(r['ms']['ai'][-1])
        batches.extend(r['batches'])
    ai=[max(b[2:]) for b in batches]
    lag=[b[1] for b in batches]
    worst=sorted(range(len(ai)),key=ai.__getitem__)[-12:]
    print(label,tails[label],'median p99',round(median(tails[label]),3),
          'lag correlation',round(correlation(ai,lag),3),
          'batch correlation',round(correlation(ai,[b[0] for b in batches]),3),
          'median max lag',median(lag),'worst 12 median max lag',median(lag[i] for i in worst))
print('candidate slower in pairs',[i for i,(x,y) in enumerate(zip(tails['checkpoint'],tails['candidate']),1) if y>x])
