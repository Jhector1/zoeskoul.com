"""Report direct module connections in both directions across the extraction."""
import re
from pathlib import Path
from collections import defaultdict
import json

edges = defaultdict(set)
for app in ('zoebuild', 'zoehosting'):
    for path in Path('apps',app,'src').rglob('*.ts*'):
        if '.test.' in path.name or '.spec.' in path.name:
            continue
        for target in re.findall(r'''["']((?:\.\./)+(?:zoebuild|zoehosting)/[^"']+|@zoeskoul/hosting-(?:core|client)/[^"']+)["']''', path.read_text()):
            if app == 'zoehosting' and target.startswith('@'):
                continue
            if target.startswith('.'):
                target = str((path.parent/target).resolve().relative_to(Path.cwd()))
            edges[str(path)].add(target)
results = []
for caller, targets in sorted(edges.items()):
    if caller.startswith('apps/zoehosting/'):
        purpose = 'Build source, entitlement or execution adapter'
        retire = 'Replace with a stable Build port and verify identical snapshot, access and Runner receipts'
    elif any('hosting-client' in t for t in targets):
        purpose = 'Public Build adapter'
        retire = 'Keep route. Remove embedded fallback after private cutover and rollback window'
    elif caller.endswith('/hostedPublicationCommand.ts'):
        purpose = 'Embedded supervisor and legacy object store injection'
        retire = 'Remove after Storage qualification and sole worker cutover including recovery'
    else:
        purpose = 'Compatibility import'
        retire = 'Migrate last consumer including renewal scripts and tests, then remove re-export'
    results.append(dict(caller=caller,targets=sorted(targets),purpose=purpose,retire=retire))
print(json.dumps(results,indent=2))
