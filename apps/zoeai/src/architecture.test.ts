import {readdirSync,readFileSync,existsSync} from 'node:fs'
import {dirname,resolve,relative,sep} from 'node:path'
import {fileURLToPath} from 'node:url'
import ts from 'typescript'
import {it,expect,vi} from 'vitest'
import {remoteTransport} from '@zoeskoul/ai-client/client'
import {offeredProjectTools,projectTools} from '@zoeskoul/ai-core/tools'

it('keeps production product code free of direct providers, shadow agents and parallel settlement',()=>{
  const violations:string[]=[]
  for(const product of ['zoebuild','zoemail']){
    const root=new URL('../../'+product+'/src/',import.meta.url)
    for(const name of readdirSync(root,{recursive:true,encoding:'utf8'})){
      if(!/\.[cm]?[jt]sx?$/.test(name)||/\.(test|spec)\./.test(name))continue
      const code=readFileSync(new URL(name.replaceAll('#','%23'),root),'utf8')
      if(/import\s+(?!type\b)[^;]*?from\s*['"]@zoeskoul\/ai-core\/(?:buildAgent|providers|mail|intentRecovery|planProject|planning)['"]/.test(code)||
        /(?:\bfrom\s*|\b(?:require|import)\s*\(?\s*)['"](?:openai|@anthropic-ai\/sdk|@google\/genai|@zoeskoul\/ai-core\/(?:realOpenAiUsageEvidence|providers|zoeOpenAiImageGeneration|zoeGeminiVideoGeneration))['"]/.test(code)||
        /create(?:OpenAi|ClaudeAi|DeepSeekAi|GeminiAi)JsonTransport|api\.(?:openai|deepseek|anthropic)\.com|generativelanguage\.googleapis\.com|function\s+(?:executeMeteredAiJsonRequest|runZoeProjectAgent|settleAiCreditReservation|reserveAiCredits)\b/.test(code))violations.push(product+'/'+name)
    }
  }
  expect(violations).toEqual([])
})
// Keep the service-only runtime boundary explicit, including barrel exports,
// dynamic literal imports and relative imports that bypass package exports.
// This intentionally follows ai-core/ai-client modules, not every workspace
// dependency or the complete Next.js production bundle.
const sourcePattern=/\.[cm]?[jt]sx?$/
const serviceOnly=new Set(['buildAgent','providers','mail','intentRecovery','planProject','planning',
  'realOpenAiUsageEvidence','zoeOpenAiImageGeneration','zoeGeminiVideoGeneration','zoeGeminiVideoCredential'])
const directProvider=/^(?:openai|@anthropic-ai\/sdk|@google\/genai|@zoeskoul\/zoeai)(?:\/|$)/
function runtimeImports(code:string,name='module.ts'):string[]{
  const source=ts.createSourceFile(name,code,ts.ScriptTarget.Latest,true)
  const imports:string[]=[]
  function add(node:ts.Node|undefined){if(node&&ts.isStringLiteralLike(node))imports.push(node.text)}
  function visit(node:ts.Node){
    if(ts.isImportDeclaration(node)){
      const clause=node.importClause, bindings=clause?.namedBindings
      if(!clause?.isTypeOnly&&!(clause&&!clause.name&&bindings&&ts.isNamedImports(bindings)&&
        bindings.elements.length>0&&bindings.elements.every(e=>e.isTypeOnly)))add(node.moduleSpecifier)
    }else if(ts.isExportDeclaration(node)){
      const clause=node.exportClause
      if(!node.isTypeOnly&&!(clause&&ts.isNamedExports(clause)&&clause.elements.length>0&&clause.elements.every(e=>e.isTypeOnly)))add(node.moduleSpecifier)
    }else if(ts.isImportEqualsDeclaration(node)&&!node.isTypeOnly&&ts.isExternalModuleReference(node.moduleReference)){
      add(node.moduleReference.expression)
    }else if(ts.isCallExpression(node)&& (node.expression.kind===ts.SyntaxKind.ImportKeyword||
        ts.isIdentifier(node.expression)&&node.expression.text==='require'))add(node.arguments[0])
    ts.forEachChild(node,visit)
  }
  visit(source)
  return imports
}
function runtimeTarget(file:string,specifier:string,root:string):string|undefined{
  const shared=/^@zoeskoul\/(ai-core|ai-client)\/(.+)$/.exec(specifier)
  if(shared)return resolve(root,'packages',shared[1]!,'src',shared[2]!)
  if(specifier.startsWith('.'))return resolve(dirname(file),specifier)
  return undefined
}
function serviceBoundary(target:string,root:string):boolean{
  const name=relative(root,target).split(sep).join('/').replace(sourcePattern,'')
  return name.startsWith('apps/zoeai/')||
    name.startsWith('packages/ai-core/src/')&&serviceOnly.has(name.slice('packages/ai-core/src/'.length))
}
function sharedSource(target:string,root:string):string|undefined{
  const name=relative(root,target).split(sep).join('/')
  if(!/^packages\/(ai-core|ai-client)\/src\//.test(name))return undefined
  const base=target.replace(/\.[cm]?jsx?$/,'')
  return [target,base+'.ts',base+'.tsx',resolve(base,'index.ts')].find(p=>sourcePattern.test(p)&&existsSync(p))
}
it('recognizes runtime imports without mistaking type-only contracts for a second agent',()=>{
  expect(runtimeImports(`import type {A} from 'types'; import {type A as B} from 'types2';
    export type {X} from 'types3'; export {type Y} from 'types4'; type T=import('types5').X;
    import {type C,run} from 'mixed'; export * from 'barrel'; export {run} from 'reexport';
    import 'side-effect'; const x=import('dynamic'); const y=require('commonjs');`))
    .toEqual(['mixed','barrel','reexport','side-effect','dynamic','commonjs'])
  const root='/repo',file='/repo/apps/zoebuild/src/lib/example.ts'
  for(const spec of ['@zoeskoul/ai-core/buildAgent','../../../../packages/ai-core/src/providers.ts',
    '../../../zoeai/src/publicWebSearch.js']){
    const target=runtimeTarget(file,spec,root)
    expect(target&&serviceBoundary(target,root)).toBe(true)
  }
  expect(serviceBoundary('/repo/packages/ai-core/src/buildAgentContract',root)).toBe(false)
})
it('keeps service-only runtime modules out of product and shared AI import chains',()=>{
  const root=fileURLToPath(new URL('../../../',import.meta.url))
  const violations:string[]=[],visited=new Set<string>()
  function inspect(file:string,chain:string[]){
    if(visited.has(file))return
    visited.add(file)
    for(const spec of runtimeImports(readFileSync(file,'utf8'),file)){
      const target=runtimeTarget(file,spec,root)
      if(directProvider.test(spec)||target&&serviceBoundary(target,root)){
        violations.push([...chain,spec].join(' -> '));continue
      }
      const next=target&&sharedSource(target,root)
      if(next)inspect(next,[...chain,relative(root,next)])
    }
  }
  for(const product of ['zoebuild','zoemail']){
    const dir=resolve(root,'apps',product,'src')
    for(const name of readdirSync(dir,{recursive:true,encoding:'utf8'})){
      if(!sourcePattern.test(name)||/\.(test|spec)\./.test(name))continue
      const file=resolve(dir,name)
      inspect(file,[relative(root,file)])
    }
  }
  expect(violations).toEqual([])
})

it('never falls back to a provider when the peer is absent',()=>{
  vi.stubEnv('ZOEAI_INTERNAL_URL','')
  vi.stubEnv('OPENAI_API_KEY','fixture')
  try{
    expect(()=>remoteTransport('openai','fixture',{userId:'u',workspaceId:'u',capability:'website.generate'})).toThrow('ZOEAI_CONFIGURATION_REQUIRED')
  }finally{vi.unstubAllEnvs()}
})
it('only offers authorized tools and gives the model no direct publish or send action',()=>{
  const grants={mediaAvailable:false,mediaGeneration:true,shopifyDiscovery:false,databaseSchema:false,mail:false,pagePlanning:false,functionalVerification:false}
  expect(offeredProjectTools(grants)).toEqual(['list','read','read_many','inspect','search','patch','stage','read_staged','unstage','propose'])
  expect(offeredProjectTools({...grants,mediaAvailable:true,mail:true})).toContain('media_generate')
  expect(projectTools.mail_prepare.approval).toBe('product review')
  expect(Object.keys(projectTools).filter(k=>/send|publish/.test(k))).toEqual([])
})
it('keeps provider SDKs, service entry points and live keys out of product deployments',()=>{
  const root=new URL('../../../',import.meta.url)
  const host=new URL('zoe-infra/hosts/web/',root)
  for(const product of ['zoebuild','zoemail']){
    const pkg=JSON.parse(readFileSync(new URL('apps/'+product+'/package.json',root),'utf8'))
    const modules=Object.keys({...pkg.dependencies,...pkg.optionalDependencies})
    expect(modules.filter(m=>/^(openai|@anthropic-ai\/sdk|@google\/genai|@zoeskoul\/zoeai)$/.test(m))).toEqual([])
    for(const name of readdirSync(host).filter(n=>n.includes(product)&&n.endsWith('.yml'))){
      expect(readFileSync(new URL(name,host),'utf8')).not.toMatch(/(?:OPENAI|ANTHROPIC|GEMINI|DEEPSEEK)_API_KEY|ZOEAI_DATA_KEY|ZOEAI_ROLE/)
    }
  }
  const compose=readFileSync(new URL('zoe-infra/hosts/zoeai/compose.yaml',root),'utf8')
  expect(compose).not.toMatch(/^\s*ports:/m)
  expect(compose.match(/ZOEAI_ROLE: worker/g)).toHaveLength(4)
  expect(compose).toContain('ZOEAI_ROLE: gateway')
})
