#!/usr/bin/env python3
"""Package only allowlisted, screened local evidence from a committed tree."""
from pathlib import Path
import hashlib
import json
import re
import shutil
import subprocess
import sys
import tarfile

out=Path(sys.argv[1]).resolve()
revision=subprocess.check_output(['git','rev-parse','HEAD'],text=True).strip()
assert out.name==revision and not subprocess.check_output(['git','status','--porcelain'])
assert json.loads((out/'release.json').read_text())['candidate']==revision
evidence=out/'evidence'
evidence.mkdir()
for file in ['implementation.md','security.md','release-recovery.md','accepted-223.sha256','combined.sha256','migrations.sha256','adapters.json','writers.json']:
    shutil.copyfile(Path('docs/zoehosting')/file,out/file)
for key in ('install build db-build authority hk context full upgrade typecheck buildsuite contracts hosting '
            'storage shared node security platform runner accounts payment zoeai zoemail ci provenance boundary '
            'transition deploy pg next checks').split():
    source=Path('.cache/hosting-final')/(key+'.log')
    data=source.read_text().replace(str(Path.cwd()),'<feature>').replace(str(Path.home()),'<home>')
    assert data.strip() and not re.search(r'(?i)(postgres(?:ql)?://[^ ]+:|-----BEGIN .*PRIVATE KEY|(?:password|secret|bearer|token)=[^ \n]{8,})',data),key
    (evidence/source.name).write_text(data)
for key,marker in {'full':'HOSTING_RESTRICTED_JOURNAL_REHEARSAL=PASS',
                   'upgrade':'UPGRADE_223_TO_224_AND_RESTORE=PASS',
                   'context':'HOSTING_ISOLATED_IMPORT=PASS','pg':'ISOLATED_BILLING_ACCEPTANCE=PASS'}.items():
    assert marker in (evidence/(key+'.log')).read_text(),key
results=dict(line.split('=',1) for line in Path('.cache/hosting-final/results').read_text().splitlines())
assert all(results.get(k)=='0' for k in ('buildsuite','typecheck','hosting','contracts','storage','zoeai','accounts','payment','zoemail','runner','next','pg','platform','shared','node','security','boundary','ci','provenance'))
(evidence/'exit-codes.json').write_text(json.dumps(results,sort_keys=True,indent=2)+'\n')
def sha(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream,'sha256').hexdigest()
files=sorted(p for p in out.rglob('*') if p.is_file() and p.name!='SHA256SUMS')
(out/'SHA256SUMS').write_text(''.join(f'{sha(p)}  {p.relative_to(out)}\n' for p in files))
subprocess.run(['shasum','-a','256','-c','SHA256SUMS'],check=True,cwd=out,stdout=subprocess.DEVNULL)
archive=Path.home()/'Downloads'/('ZoeHosting-V1-review-'+revision[:12]+'.tar.gz')
with tarfile.open(archive,'x:gz',compresslevel=1) as tar:
    tar.add(out,arcname=out.name)
with tarfile.open(archive,'r|gz') as tar:
    expected={out.name+'/'+str(p.relative_to(out)):sha(p) for p in files+[out/'SHA256SUMS']}
    for item in tar:
        if item.isdir():continue
        assert item.isfile() and item.name in expected
        with tar.extractfile(item) as stream:
            h=hashlib.sha256()
            for block in iter(lambda:stream.read(1048576),b''):h.update(block)
            assert h.hexdigest()==expected.pop(item.name)
    assert not expected
checksum=sha(archive)
Path(str(archive)+'.sha256').write_text(checksum+'  '+archive.name+'\n')
print(archive,checksum,archive.stat().st_size)
