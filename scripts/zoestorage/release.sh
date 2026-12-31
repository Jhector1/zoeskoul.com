#!/usr/bin/env bash
# Local review materials only. No image build, branch changes or publishing.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../.."
base=a51a11155aa015449f1ac570275622f698d21d52
review=df726f5a940b6b60a021cb49b3dbbcb9d052d957
ref=refs/heads/feature/zoestorage-v1
test "$(git symbolic-ref HEAD)" = "$ref"
test -z "$(git status --porcelain --untracked-files=all)"
rev=$(git rev-parse HEAD)
git merge-base --is-ancestor "$base" "$rev"
git merge-base --is-ancestor "$review" "$rev"
git diff --exit-code "$review" "$rev" -- packages/db/prisma/migrations docs/zoestorage/migrations.sha256
python3 -B scripts/zoestorage/latency.py
git merge-base --is-ancestor e46ff481b4591e6b6c4e67fd745c0f291f378172 "$rev"
shasum -a 256 -c docs/zoestorage/migrations.sha256 >/dev/null
test "$(find packages/db/prisma/migrations -name migration.sql | wc -l | tr -d ' ')" = "$(wc -l < docs/zoestorage/migrations.sha256 | tr -d ' ')"
name=zoestorage-v1-candidate-$(git rev-parse --short=12 "$rev")
out="$PWD/.cache/$name"
mkdir -p .cache
mkdir "$out"
archive(){
  git archive --format=tar --prefix="$name/" "$rev" -- . \
    ':(exclude)apps/web/src/components/code/runner/components/sql.zip' \
    ':(exclude,glob)**/.env*' | gzip -n -6
}
archive > "$out/source.tar.gz"
test "$(archive | shasum -a 256 | cut -d' ' -f1)" = "$(shasum -a 256 "$out/source.tar.gz" | cut -d' ' -f1)"
tar -tzf "$out/source.tar.gz" > "$out/paths"
if grep -Eq '/(node_modules|\.git|\.env[^/]*|\.cache|\.aws|secrets)(/|$)|\.(pem|key|dump|sqlite|pfx|zip|p12)$' "$out/paths"; then
  echo "Review unexpected archive entry" >&2
  exit 1
fi
grep -q '/apps/zoestorage/src/main.ts$' "$out/paths"
grep -q '/zoe-infra/hosts/zoestorage/runtime.env.example$' "$out/paths"
test "$(git rev-parse "$ref")" = "$rev"
git bundle create "$out/changes.bundle" "$base..$ref"
test "$(git bundle list-heads "$out/changes.bundle")" = "$rev $ref"
git bundle verify "$out/changes.bundle"
git bundle create "$out/v1h1.bundle" "$review..$ref"
test "$(git bundle list-heads "$out/v1h1.bundle")" = "$rev $ref"
git bundle verify "$out/v1h1.bundle"
printf '%s\n' "$rev" > "$out/COMMIT"
{
 echo "Baseline $base"
 git log --reverse --format='%H %s' "$base..$rev"
} > "$out/history.txt"
git archive "$rev" docs/zoestorage | tar -xf - -C "$out"
test "$(git rev-parse HEAD)" = "$rev"
test -z "$(git status --porcelain --untracked-files=all)"
cd "$out"
shasum -a 256 source.tar.gz changes.bundle v1h1.bundle COMMIT history.txt paths > SHA256SUMS
find docs/zoestorage -type f | LC_ALL=C sort | while IFS= read -r f; do
  shasum -a 256 "$f"
done >> SHA256SUMS
shasum -a 256 -c SHA256SUMS
echo "$out"
