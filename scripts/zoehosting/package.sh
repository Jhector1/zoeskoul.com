#!/usr/bin/env bash
# Local source handoff only. Never invoke an image builder or registry.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../.."
base=65c030be59c40f4c63b11bd0d7a79243e05830af
ref=refs/heads/feature/zoehosting-v1
test "$(git symbolic-ref HEAD)" = "$ref"
test -z "$(git status --porcelain)"
test "$(git rev-parse --is-shallow-repository)" = false
git merge-base --is-ancestor "$base" HEAD
git diff --check "$base" HEAD
shasum -a 256 -c docs/zoehosting/migrations.sha256 >/dev/null
shasum -a 256 -c docs/zoehosting/accepted-223.sha256 >/dev/null
shasum -a 256 -c docs/zoehosting/combined.sha256 >/dev/null
sha=$(git rev-parse HEAD)
tree=$(git rev-parse HEAD^{tree})
out="$HOME/Downloads/ZoeHosting-V1-65c030be/$sha"
mkdir -p "$(dirname "$out")"
mkdir "$out"
git archive --format=tar --prefix="ZoeHosting-$sha/" "$sha" | gzip -n > "$out/source.tar.gz"
git bundle create "$out/history.bundle" "$ref" "^$base"
git bundle verify "$out/history.bundle"
test "$(git bundle list-heads "$out/history.bundle" "$ref")" = "$sha $ref"
git log --reverse --format='%H %s' "$base..$sha" > "$out/history.txt"
git diff --stat --stat-width=140 "$base" "$sha" > "$out/changes.txt"
git diff --name-status "$base" "$sha" > "$out/files.tsv"
mkdir -p .cache
verify=$(mktemp -d "$PWD/.cache/verify-hosting.XXXXXXXX")
git init -q --bare "$verify/review.git"
git --git-dir="$verify/review.git" fetch --quiet --no-tags "$PWD" "$base"
git --git-dir="$verify/review.git" fetch --quiet --no-tags "$out/history.bundle" "$ref:$ref"
git --git-dir="$verify/review.git" symbolic-ref HEAD "$ref"
test "$(git --git-dir="$verify/review.git" rev-parse HEAD)" = "$sha"
git --git-dir="$verify/review.git" fsck --connectivity-only
python3 - "$out" "$base" "$sha" "$tree" <<'PY'
from pathlib import Path
import gzip,hashlib,json,runpy,subprocess,sys,tarfile
folder,base,sha,tree=sys.argv[1:]
folder=Path(folder)
archive=folder/'source.tar.gz'
with gzip.open(archive) as f:
    actual=subprocess.check_output(['git','get-tar-commit-id'],input=f.read(1024)).decode().strip()
    assert actual==sha
prefix='ZoeHosting-'+sha+'/'
with tarfile.open(archive,'r|gz') as tar:
    names={item.name for item in tar if not item.isdir()}
tracked={prefix+p for p in subprocess.check_output(['git','ls-tree','-rz','--name-only',sha]).decode().split('\0') if p}
assert names==tracked,(len(names),len(tracked))
def digest(path):
    with path.open('rb') as f:return hashlib.file_digest(f,'sha256').hexdigest()
files={p.name:{'bytes':p.stat().st_size,'sha256':digest(p)} for p in sorted(folder.iterdir())}
manifest=dict(product='ZoeHosting V1',kind='local-source-review',branch='feature/zoehosting-v1',
              baseline=base,candidate=sha,tree=tree,tracked_files=len(names),artifacts=files,
              canonical_migrations=runpy.run_path("packages/db/scripts/bootstrap-fresh-database.py")["EXPECTED_MIGRATION_COUNT"],migrations_sha256=digest(Path('docs/zoehosting/combined.sha256')),
              bundle_prerequisite=base,evidence=prefix+'docs/zoehosting/implementation.md',ci_image=None,merged=False,production_activation='NOT_AUTHORIZED')
(folder/'release.json').write_text(json.dumps(manifest,indent=2,sort_keys=True)+'\n')
PY
test "$(git rev-parse HEAD)" = "$sha"
(cd "$out" && shasum -a 256 changes.txt files.tsv history.bundle history.txt release.json source.tar.gz > SHA256SUMS && shasum -a 256 -c SHA256SUMS)
python3 -B scripts/zoehosting/review-archive.py "$out"
echo "$out"
