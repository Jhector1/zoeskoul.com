import {createHash} from 'node:crypto'
import {headers,routes,secret,type Peer,type Grant,type Verification} from './protocol'
import {BUILD_MEDIA_LIMITS} from '@zoeskoul/build-contracts'

function fail():never{throw Error('STORAGE_UNAVAILABLE')}
async function request(peer:Peer,input:unknown,signal?:AbortSignal){
  const origin=process.env.ZOESTORAGE_INTERNAL_URL
  if(!origin||!/^http:\/\/(?:zoestorage|127\.0\.0\.1):[1-9]\d{0,4}$/.test(origin))fail()
  const body=JSON.stringify(input)
  const timeout=AbortSignal.timeout(peer==='ai'?30_000:900_000)
  const response=await fetch(origin+routes[peer],{method:'POST',headers:headers(peer,secret(peer),body),body,
    signal:signal?AbortSignal.any([timeout,signal]):timeout,redirect:'error',cache:'no-store'})
  if(!response.ok){await response.body?.cancel();fail()}
  return response
}
export async function verifyOriginal(input:Verification){
  const response=await request('build',input)
  if(response.status!==204||response.headers.get('x-storage-digest')!==input.sha256)fail()
}
export async function readImage(grant:Grant,signal?:AbortSignal){
  const {byteLength,sha256}=grant.image
  if(!Number.isSafeInteger(byteLength)||byteLength<1||byteLength>BUILD_MEDIA_LIMITS.imageBytes)fail()
  const response=await request('ai',grant,signal)
  if(!response.body||response.headers.get('content-length')!==String(byteLength)){
    await response.body?.cancel()
    fail()
  }
  const out=Buffer.alloc(byteLength), reader=response.body.getReader()
  let offset=0
  try{
    for(;;){
      const {done,value}=await reader.read()
      if(done)break
      if(offset+value.length>byteLength)fail()
      out.set(value,offset)
      offset+=value.length
    }
  }finally{await reader.cancel()}
  if(offset!==byteLength||createHash('sha256').update(out).digest('hex')!==sha256)fail()
  return out
}
