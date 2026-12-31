import {it,expect} from 'vitest'
import {checkGrant,headers,proof,secret,matches,imageGrant,inspectionRoute} from '@zoeskoul/storage-client/protocol'
import {randomBytes} from 'node:crypto'

it('binds capability, payload, timestamp and nonce to the peer',()=>{
  const key=randomBytes(32).toString('hex'),body='{}'
  const h=headers('ai',key,body), time=h['x-storage-time'],nonce=h['x-storage-nonce']
  const signature=h['x-storage-proof']
  expect(matches(signature,proof('ai',key,body,time,nonce))).toBe(true)
  for(const wrong of [proof('build',key,body,time,nonce),proof('ai',key,'[]',time,nonce),
      proof('ai',key,body,'0',nonce),proof('ai',key,body,time,'x')])expect(matches(signature,wrong)).toBe(false)
  const signed=headers('build',key,body,inspectionRoute)
  expect(matches(signed['x-storage-proof'],proof('build',key,body,signed['x-storage-time'],signed['x-storage-nonce'],inspectionRoute))).toBe(true)
  expect(matches(signed['x-storage-proof'],proof('build',key,body,signed['x-storage-time'],signed['x-storage-nonce']))).toBe(false)
  expect(()=>secret('build',{ZOESTORAGE_BUILD_SECRET:key,ZOESTORAGE_AI_SECRET:key})).toThrow()
})
it('rejects grant tampering and expiration',()=>{
  const key=randomBytes(32).toString('hex')
  process.env.ZOESTORAGE_BUILD_SECRET=key
  try{
    const g=imageGrant({ownerId:'owner',buildProjectId:'site',jobId:'job',mimeType:'image/png',
      assetId:'asset_123456789',byteLength:128,sha256:'a'.repeat(64)})
    expect(checkGrant(g,key)).toBe(true)
    expect(checkGrant({...g,image:{...g.image,ownerId:'other'}},key)).toBe(false)
    expect(checkGrant({...g,expires:0},key)).toBe(false)
  }finally{delete process.env.ZOESTORAGE_BUILD_SECRET}
})
