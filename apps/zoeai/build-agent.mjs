import {build} from 'esbuild'
import {resolve} from 'node:path'
const result=await build({entryPoints:['src/agentEntry.ts'],outfile:'dist/project.mjs',bundle:true,platform:'node',
  target:'node22',format:'esm',metafile:true,alias:{'@':resolve('../zoebuild/src')},nodePaths:[resolve('node_modules')],external:['typescript'],
  plugins:[{name:'node-server',setup(ctx){
    ctx.onResolve({filter:/^server-only$/},()=>({path:'server-only',namespace:'server'}))
    ctx.onLoad({filter:/.*/,namespace:'server'},()=>({contents:''}))
  }}]})
const imports=Object.values(result.metafile.outputs)[0].imports.map(i=>i.path)
if(imports.some(i=>!['node:crypto','crypto','node:path','path','typescript','node:util','node:buffer','node:module'].includes(i)))
  throw Error('Unreviewed agent dependency '+imports.join(','))
await import('./dist/project.mjs')
