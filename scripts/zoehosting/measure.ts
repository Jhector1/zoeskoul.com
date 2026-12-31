import {createHash} from 'node:crypto'
import {verifiedPublicationChunks} from '../../packages/storage-core/src/publicationIdentity'
import {validateCustomerHostname} from '../../apps/zoebuild/src/lib/build/customerHostnamePolicy'
import {isCustomDomainPair} from '../../apps/zoebuild/src/lib/build/hostedCustomDomainPair'
import {platformPublicHostname} from '../../apps/zoebuild/src/lib/build/hostedDomainRedirectPolicy'
import assert from 'node:assert/strict'
const samples:Record<string,unknown>={}
async function sample(name:string,n:number,fn:()=>Promise<void>){
 const times:number[]=[]
 for(let i=-5;i<n;i++){
  const start=performance.now()
  await fn()
  if(i>=0) times.push(performance.now()-start)
 }
 times.sort((a,b)=>a-b)
 const [median,p95,p99]=[.5,.95,.99].map(p=>times[Math.ceil(n*p)-1])
 samples[name]={n,median,p95,p99}
}
const data=Buffer.alloc(4*1024*1024,43)
const digest=createHash('sha256').update(data).digest('hex')
async function main(){
const start=process.cpuUsage()
await sample('domainPolicy1000Ms',200,async()=>{
 for(let i=0;i<1000;i++){
  assert(validateCustomerHostname('www.site'+i+'.com').ok)
  assert(isCustomDomainPair('site.com','www.site.com'))
  assert.equal(platformPublicHostname('site.sites.zoebuild.test','zoebuild.site'),'site.zoebuild.site')
 }
})
await sample('verified4MiBMs',100,async()=>{
 let n=0
 for await(const chunk of verifiedPublicationChunks([data],digest,data.length))n+=chunk.length
 assert.equal(n,data.length)
})
console.log(JSON.stringify({samples,cpuUs:process.cpuUsage(start),maxRSSKiB:process.resourceUsage().maxRSS,node:process.version},null,2))

}
void main()
