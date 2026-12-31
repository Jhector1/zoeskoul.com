// Use the compiler's resolved, tree-shaken inputs. Type-only edges and unused
// exports don't prove a product can call a provider.
import {build} from '../../apps/zoeai/node_modules/esbuild/lib/main.js'
import {readFileSync,writeFileSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import {resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
process.chdir(fileURLToPath(new URL('../..',import.meta.url)))
const files=execFileSync('git',['ls-files','apps/zoebuild/src','apps/zoemail/src','apps/zoeai/src','packages/ai-core/src','packages/ai-client/src','packages/ai-json/src','packages/build-ai/src','packages/build-routing/src','packages/zoemail-ui/src'],{encoding:'utf8',maxBuffer:4e6})
 .trim().split('\n').filter(p=>/\.[cm]?[jt]sx?$/.test(p)&&!/(?:\.(?:test|spec|fixture|d)\.|\/tests?\/)/.test(p))
const buildRoot='apps/zoebuild/src/'
const roots={
  Build:files.filter(p=>p.startsWith(buildRoot)&&(/\/(?:assistant\/.*|media\/generate|build\/plan|zoemail)\/route\.ts$/.test(p)||/zoeAssistant(?:Intent|Edit|Answer)Service\.ts$/.test(p))),
  Mail:['apps/zoemail/src/studio.ts'],
  Service:['apps/zoeai/src/main.ts','apps/zoeai/src/agentEntry.ts']
}
const reached=new Map()
for(const [group,entryPoints] of Object.entries(roots)){
  const compiled=await build({entryPoints,outdir:'tmp/graph',write:false,bundle:true,metafile:true,platform:'node',format:'esm',target:'node22',packages:'external',
    alias:{'@':resolve(buildRoot),'@zoeskoul/ai-core':resolve('packages/ai-core/src'),'@zoeskoul/ai-client':resolve('packages/ai-client/src'),
      '@zoeskoul/ai-json':resolve('packages/ai-json/src/index.ts'),'@zoeskoul/build-ai':resolve('packages/build-ai/src/index.ts'),
      '@zoeskoul/build-routing':resolve('packages/build-routing/src/index.ts')},
    external:['*.css','*.svg','*.mjs','*.node','*.wasm'],logLevel:'silent'})
  const live=new Set()
  for(const file of Object.values(compiled.metafile.outputs)){
    for(const [p,info] of Object.entries(file.inputs))if(info.bytesInOutput>0)live.add(p)
  }
  console.log(group,entryPoints.length,'roots',live.size,'runtime inputs')
  if(group!=='Service'){
    for(const p of live)if(/\/ai-core\/src\/(?:buildAgent|providers|mail|planning|planProject|intentRecovery|zoeOpenAiImageGeneration|zoeGeminiVideoGeneration)\.ts$|\/zoeai\/src\//.test(p))throw Error('Product includes service engine '+p)
    const code=compiled.outputFiles.map(f=>f.text).join('\n')
    if(/api\.(?:openai|deepseek|anthropic)\.com\/(?:v1\/)?(?:responses|messages|chat\/completions)|generativelanguage\.googleapis\.com\/v/.test(code))throw Error('Provider implementation reachable from '+group)
    if(![...live].some(p=>p.includes('packages/ai-client/')))throw Error('Missing client '+group)
  }
  for(const p of live)reached.set(p,[...(reached.get(p)??[]),group])
}
const rows=['source\tclassification\tcompiled into selected entries']
for(const p of files){
  const code=readFileSync(p,'utf8')
  const groups=reached.get(p)??[]
  const product=p.startsWith(buildRoot)||p.startsWith('apps/zoemail/')
  let kind
  if(product){
    if(!groups.length&&!/\bai\b|zoeai|zoe(?:agent|chat|assistant|conversation|projectagent)|aiCredit|openai|deepseek|gemini|AiJson|\bLLM\b|ai-core|ai-client|textModel|mediaGeneration/i.test(p+'\n'+code))continue
    kind=/\/(?:zoeProjectAgentLoop|zoeBrowserDebugAgent|zoeReadOnlyIntentRecovery|zoeConversationTransport|createZoeBuildAiPlanner|costAwareZoeBuildPlanning)\.ts$/.test(p)?'shared contract or client':/\/components\/|\.tsx$|Presentation|Activity|SourceCards/.test(p)?'product presentation':
      /^(?:import "server-only";\s*)?export [^;]*from ["']@zoeskoul\/ai-core/.test(code.trim())&&code.length<800?'temporary compatibility':'product domain'
  }else if(p.includes('/zoemail-ui/'))kind='product presentation'
  else if(p.includes('/ai-client/')||/Contract|Limits|tools\.ts|mediaClient|queryRedaction|selectionError/.test(p))kind='shared contract or client'
  else if(/\/ai-core\/src\/(?:aiCredit|productionAiBilling|reviewed|published|verified|metered|generationFunding)/.test(p))kind='shared contract or client'
  else if(p.includes('ai-core/')&&groups.includes('Build')&&!groups.includes('Service'))kind='shared contract or client'
  else kind='canonical ZoeAI'
  rows.push([p,kind,groups.join(',')||'outside selected entries'].join('\t'))
}
writeFileSync('docs/zoeai/inventory.tsv',rows.join('\n')+'\n')
