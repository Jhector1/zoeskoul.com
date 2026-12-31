import { createOpenAiJsonTransport } from '../../packages/ai-json/src/index'
const transport = createOpenAiJsonTransport({
  model: 'fixture', apiKey: 'fixture',
  fetchImpl: async () => new Response(JSON.stringify({output_text:'{"ok":true}'}))
})
async function run(){
  const times:number[]=[]
  for(let i=0;i<1100;i++){
    const start=performance.now()
    await transport.generateJsonText({system:'fixture',user:'a'.repeat(4096),schemaName:'Fixture'})
    if(i>=100)times.push(performance.now()-start)
  }
  console.log({inProcessAdapterP95ms:times.sort((a,b)=>a-b)[949]})
}
void run()
