// No package dependencies; run with Node 22+ (type stripping) and Python 3.
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { ZOEBUILD_HOSTING_LIMITS as limits } from '../packages/build-contracts/src/zoebuildResourcePolicy.ts';

const root = new URL('../zoe-infra/hosts/zoebuild/', import.meta.url);
const artifact = 'hosting-resource-policy.generated.json';
// Generated inline bindings keep the existing single-file Python controller,
// signer image and Pages proxy assembly compatible. Formatting is intentional:
// the first generation preserves the byte-for-byte enrolled release sources.
// These are output locations and formatting rules, never independent budgets.
const python = {
  MAX_BODY:['bufferedRequestBytes','kib'], MAX_RESPONSE:['bufferedResponseBytes','mib'],
  MAX_HEADERS:['headerBytes','decimal'], MAX_FRAME:['frameBytes','mib'],
  STREAM_CHUNK:['streamChunkBytes','kib'], STREAM_BODY:['streamRequestBytes','mib'],
  STREAM_RESPONSE:['streamResponseBytes','mib'], STREAM_SECONDS:['streamSeconds','decimal'],
  STREAM_IDLE:['streamIdleSeconds','decimal'], WS_SECONDS:['websocketSeconds','decimal'],
  WS_IDLE:['websocketIdleSeconds','decimal'], WS_BYTES:['websocketBytes','mib'],
};
const bindings = [
  ['ingress-signer/preview-edge-contract.mjs', /^export const MAX_BODY\s*=\s*([^;\n]+);/gmd, 'previewRequestBytes','spacedKib'],
  ['cloudflare-edge/preview-worker.mjs', /^const PUBLISHED_STREAM_BODY\s*=\s*([^;\n]+);/gmd, 'streamRequestBytes','mib'],
  ['cloudflare-edge/preview-worker.mjs', /await boundedBody\(request,\s*([^()]+)\)/gd, 'bufferedRequestBytes','kib'],
  ['publish-control/publication_runtime.py', /^MAX_OBJECT = ([^\n]+)$/gmd, 'publicationObjectBytes','spacedMib'],
  ['publish-control/publication_runtime.py', /^MAX_FILE = ([^\n]+)$/gmd, 'publicationArtifactFileBytes','decimal'],
  ['publish-control/publication_runtime.py', /^MAX_TOTAL = ([^\n]+)$/gmd, 'publicationArtifactTotalBytes','spacedMib'],
  ['publish-control/publication_runtime.py', /len\(a\["files"\]\) <= (\d+), "Artifact file limit"/gd, 'publicationArtifactFiles','decimal'],
  ['publish-control/publication_runtime.py', /^MAX_PROBE_BODY = ([^\n]+)$/gmd, 'bufferedResponseBytes','spacedMib'],
  ['publish-control/publication_runtime.py', /const bufferedMax=([^;]+);/gd, 'bufferedResponseBytes','mib'],
  ['publish-control/production_runtime.py', /len\(files\)<(\d+),'HOSTING_RETAINED_ARTIFACT_INVALID'/gd, 'publicationArtifactFiles','decimal'],
  ...Object.entries(python).map(([name,[key,style]]) => ['publish-control/hosted_application_http.py', new RegExp(`^${name}\\s*=\\s*([^\\n]+)$`, 'gmd'), key,style]),
];
function format(value, style) {
  if (!Number.isSafeInteger(value) || value <= 0) throw Error('Invalid hosting policy value: '+value);
  if (style === 'spacedMib' && value % (1024*1024) === 0) return `${value/(1024*1024)} * 1024 * 1024`;
  if (style === 'mib' && value % (1024*1024) === 0) return `${value/(1024*1024)}*1024*1024`;
  if ((style === 'kib' || style === 'spacedKib') && value % 1024 === 0) return `${value/1024}${style === 'kib' ? '*' : ' * '}1024`;
  return String(value);
}

// Plan all changes before writing anything. A missing/ambiguous binding or a
// changed expression shape needs code review, not a best-effort substitution.
export function renderHostingPolicy(read, policy = limits) {
  const outputs = new Map();
  for (const [path, pattern, key, style] of bindings) {
    const source = outputs.has(path) ? outputs.get(path) : read(path);
    const matches = [...source.matchAll(pattern)];
    if (matches.length !== 1 || !/^\d+(?:\s*\*\s*\d+)*$/.test(matches[0][1].trim())) {
      throw Error(`${path}: missing, ambiguous or nonliteral generated binding ${key}`);
    }
    const [start,end] = matches[0].indices[1];
    outputs.set(path, source.slice(0,start) + format(policy[key],style) + source.slice(end));
  }
  outputs.set(artifact, JSON.stringify(policy, null, 2) + '\n');
  return outputs;
}

export function runHostingPolicy(mode, read, write, policy = limits) {
  if (!['--check','--generate'].includes(mode)) throw Error('Expected --check or --generate');
  const outputs = renderHostingPolicy(read, policy);
  const changes = [...outputs].filter(([path,content]) => read(path) !== content);
  if (mode === '--check' && changes.length) {
    throw Error('Stale generated hosting policy outputs:\n'+changes.map(([path])=>path).join('\n'));
  }
  if (mode === '--generate') for (const [path,content] of changes) write(path,content);
  return changes.map(([path]) => path);
}

// Verify only the current candidate pins. Historical identities must never be
// updated by this generator, and a matching hash is not rollout authorization.
export function verifyHostingReleasePins(read) {
  const candidate = read('cloudflare-edge/publication_canary.py').split('def candidate():')[1]?.split('def inventory(')[0];
  const expected = candidate?.split('    expected = {')[1]?.split('    }')[0];
  if (!expected) throw Error('Missing reviewed Worker candidate pin inventory');
  const manifest = read('production/CONTROLLER.sha256');
  const sha = path => createHash('sha256').update(read(path)).digest('hex');
  const pins = [
    ...['cloudflare-edge/preview-worker.mjs','ingress-signer/preview-edge-contract.mjs'].map(path => [path, [...expected.matchAll(new RegExp(`^\\s*'${path.replaceAll('.', '\\.')}': '([a-f0-9]{64})',\\s*$`,'gm'))]]),
    ...['hosted_application_http.py','publication_runtime.py','production_runtime.py','publication_http.py','production_gateway.py'].map(name => [`publish-control/${name}`, [...manifest.matchAll(new RegExp(`^([a-f0-9]{64})  controller/${name.replaceAll('.', '\\.')}$`,'gm'))]]),
  ];
  const stale = pins.filter(([path,matches]) => matches.length !== 1 || matches[0][1] !== sha(path));
  if (stale.length) throw Error('Hosting release pins require explicit review: '+stale.map(([path])=>path).join(', '));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.length !== 1) throw Error('Expected --check or --generate');
  const read = path=>readFileSync(new URL(path,root),'utf8');
  const changes = runHostingPolicy(args[0], read, (path,content)=>writeFileSync(new URL(path,root),content));
  // The existing Pages generator assembles the signer and Worker into its
  // inline runtime template. Regenerate/check it through that same owner.
  execFileSync('python3', ['-B',fileURLToPath(new URL('cloudflare-edge/pages_preview_package.py',root)),
    args[0] === '--generate' ? 'sync-runtime-template' : 'check-runtime-template'], {stdio:'inherit'});
  if (args[0] === '--check') verifyHostingReleasePins(read);
  console.log(`Hosting policy artifact and ${bindings.length} generated source bindings verified`);
  if (changes.some(path=>path!==artifact)) {
    console.log('Generated runtime source changed: '+changes.join(', '));
    console.log('RELEASE REVIEW REQUIRED: do not deploy until candidate pins, historical transitions, generated Pages template and release tests are reviewed. No release pins were changed.');
  }
}
