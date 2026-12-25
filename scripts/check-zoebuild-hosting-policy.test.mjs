import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { ZOEBUILD_HOSTING_LIMITS as limits } from '../packages/build-contracts/src/zoebuildResourcePolicy.ts';
import { runHostingPolicy, verifyHostingReleasePins } from './check-zoebuild-hosting-policy.mjs';

const root = new URL('../zoe-infra/hosts/zoebuild/', import.meta.url);
const actual = path => readFileSync(new URL(path,root),'utf8');
const artifact = 'hosting-resource-policy.generated.json';
const worker = 'cloudflare-edge/preview-worker.mjs';
const signer = 'ingress-signer/preview-edge-contract.mjs';
const controller = 'publish-control/hosted_application_http.py';
const publication = 'publish-control/publication_runtime.py';
const production = 'publish-control/production_runtime.py';
function fixture() {
  const files = new Map();
  return { files, read: path => files.has(path) ? files.get(path) : actual(path), write: (path,value) => files.set(path,value) };
}

test('checked-in source and artifact are deterministic and reviewed pins match', () => {
  const {read,write,files} = fixture();
  assert.deepEqual(runHostingPolicy('--check',read,write),[]);
  assert.deepEqual(runHostingPolicy('--generate',read,write),[]);
  assert.equal(files.size,0);
  verifyHostingReleasePins(read);
});

test('every hosting policy field propagates to its enrolled runtime consumers', () => {
  for (const key of Object.keys(limits)) {
    const {read,write,files} = fixture();
    const changed = {...limits,[key]:limits[key]+1};
    assert.throws(()=>runHostingPolicy('--check',read,write,changed),/Stale generated hosting policy/);
    assert.equal(files.size,0);
    const expected = key === 'previewRequestBytes' ? [signer] :
      ['streamRequestBytes','bufferedRequestBytes'].includes(key) ? [worker,controller] :
      key === 'bufferedResponseBytes' ? [publication,controller] :
      key === 'publicationArtifactFiles' ? [publication,production] :
      key.startsWith('publication') ? [publication] : [controller];
    assert.deepEqual(new Set(runHostingPolicy('--generate',read,write,changed)),new Set([...expected,artifact]),key);
    assert.equal(JSON.parse(read(artifact))[key],changed[key]);
    for (const path of expected) assert.notEqual(read(path),actual(path),key+' '+path);
    assert.deepEqual(runHostingPolicy('--check',read,write,changed),[]);
    assert.deepEqual(runHostingPolicy('--generate',read,write,changed),[]);
    assert.throws(()=>verifyHostingReleasePins(read),/release pins require explicit review/);
    // Returning to the canonical values regenerates the exact enrolled bytes.
    runHostingPolicy('--generate',read,write);
    for (const path of [...expected,artifact]) assert.equal(read(path),actual(path));
    verifyHostingReleasePins(read);
  }
});

test('missing, duplicate and nonliteral bindings stop before any writes', () => {
  for (const replacement of ['', 'MAX_BODY=unreviewed()', 'MAX_BODY=1\nMAX_BODY=2']) {
    const {read,write,files} = fixture();
    files.set(controller,actual(controller).replace(/^MAX_BODY=.*$/m,replacement));
    const before = new Map(files);
    assert.throws(()=>runHostingPolicy('--generate',read,write,{...limits,previewRequestBytes:limits.previewRequestBytes+1}),/missing, ambiguous or nonliteral/);
    assert.deepEqual(files,before);
  }
});

test('stale JSON and manual literal edits fail check and regenerate from policy', () => {
  const {read,write,files} = fixture();
  files.set(artifact,'{}\n');
  files.set(signer,actual(signer).replace(/^export const MAX_BODY\s*=.*$/m,'export const MAX_BODY = 1;'));
  assert.throws(()=>runHostingPolicy('--check',read,write),/Stale generated hosting policy/);
  assert.throws(()=>verifyHostingReleasePins(read),/release pins require explicit review/);
  runHostingPolicy('--generate',read,write);
  assert.equal(read(signer),actual(signer));
  assert.equal(read(artifact),actual(artifact));
  verifyHostingReleasePins(read);
});

test('gateway transport and delivery changes require reviewed controller pins', () => {
  for (const name of ['publication_http.py','production_gateway.py']) {
    const {read,files}=fixture();
    const path='publish-control/'+name;
    files.set(path,actual(path)+'\n');
    assert.throws(()=>verifyHostingReleasePins(read),/release pins require explicit review/);
  }
});
