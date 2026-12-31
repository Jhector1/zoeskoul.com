#!/usr/bin/env bash
# Local review materials only. No image build, branch changes or publishing.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../.."
base=a51a11155aa015449f1ac570275622f698d21d52
ref=refs/heads/feature/zoestorage-v1
test "$(git symbolic-ref HEAD)" = "$ref"
test -z "$(git status --porcelain --untracked-files=all)"
rev=$(git rev-parse HEAD)
git merge-base --is-ancestor "$base" "$rev"
test "$(git rev-list --count "$base..$rev")" = 4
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
{
 echo "Baseline $base"
 git log --reverse --format='%H %s' "$base..$rev"
} > "$out/history.txt"
cd "$out"
shasum -a 256 source.tar.gz changes.bundle history.txt paths > SHA256SUMS
shasum -a 256 -c SHA256SUMS
echo "$out"
