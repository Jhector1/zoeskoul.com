"""Rebuild the baseline source index, including read paths outside ZoeBuild."""
import re, subprocess
from pathlib import Path
base='65c030be59c40f4c63b11bd0d7a79243e05830af'
pattern=r'hosted[A-Z]|BuildHosted|BuildCustomDomain|CustomHostname|ZOEBUILD_HOST|PublicationStore|publishBundle|publicationKey|ingress.sign|hosted.renew|fenced.apply|zoebuild.publish|zoestorage|housekeeper|publish.origin|Caddyfile|ProductionRuntime|hosting.resource'
data=subprocess.check_output(['git','grep','-nI','-E',pattern,base,'--','apps','packages','zoe-infra','scripts','.github','infra']).decode()
rows={}
for line in data.splitlines():
 _,path,num,body=line.split(':',3)
 if re.search(r'test|fixture|node_modules|\.md$|lock\.yaml',path):continue
 hits=rows.setdefault(path,[set(),set()])
 hits[0].add(int(num))
 if re.search(r'create|update|delete|INSERT|UPDATE|DELETE|apply|deploy|enqueue|activate|provision|dispatch|remove|pull|replace|renew|grant',body,re.I):hits[1].add(int(num))
print('source\tmatched_lines\tpossible_writes')
for path,cols in sorted(rows.items()):
 print(path,*[','.join(map(str,sorted(c))) or '-' for c in cols],sep='\t')
