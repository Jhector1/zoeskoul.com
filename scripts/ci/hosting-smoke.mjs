import {createRequire,registerHooks} from 'node:module'
import {pathToFileURL} from 'node:url'
import assert from 'node:assert/strict'
const load=createRequire(import.meta.url)
const marker=pathToFileURL(load.resolve('next/dist/compiled/server-only/empty.js')).href
registerHooks({resolve(specifier,context,next){
 return specifier==='server-only'?{url:marker,shortCircuit:true}:next(specifier,context)
}})
load('tsx/cjs/api').register({tsconfig:'./tsconfig.json'})
assert.equal(typeof load('./src/http/api.ts').api,'function')
assert.equal(typeof load('./src/authority/service.ts').execute,'function')
assert.equal(typeof load('./src/publication/hostedPublicationCommand.ts').startHostedPublicationSupervisor,'function')
assert.equal(typeof load('./src/authority/privateCommand.ts').privateCommands,'function')
assert.equal(load('../zoebuild/scripts/zoebuild-production-services.cjs').authorityAddress('10.0.0.1:33004'),'10.0.0.1')
assert.equal(process.getuid()>0,true)
console.log('HOSTING_ISOLATED_IMPORT=PASS')
