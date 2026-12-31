import {readdirSync,readFileSync} from 'node:fs'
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
