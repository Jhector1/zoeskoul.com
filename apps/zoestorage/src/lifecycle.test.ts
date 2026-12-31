import {it,expect,vi} from 'vitest'
import {createHash,randomUUID} from 'node:crypto'
import type {Pool} from 'pg'
import {retirementKey,bufferedIdentity} from '@zoeskoul/storage-client/protocol'
import {buildMediaObjectKey} from '@zoeskoul/storage-core/keys'
import {dispatched,retirementAuthority} from './retirementAuthority'
import {objectAuthority} from './objectAuthority'

const scope={ownerId:'owner',buildProjectId:'site'}
const bytes=Buffer.from('test'),digest=createHash('sha256').update(bytes).digest('hex')
const key=buildMediaObjectKey(scope,'asset_'+'d'.repeat(32),digest)
const write={...scope,key,kind:'original' as const,mimeType:'image/png',byteLength:4}
const signal=new AbortController().signal
it('rejects cross-project, cross-namespace and extra retirement capabilities',()=>{
  const stale={...scope,key,action:'stale' as const}
  expect(retirementKey(stale)).toBe(key)
  for(const input of [{...stale,ownerId:'other'},{...stale,buildProjectId:'other'},
    {...stale,action:'orphan' as const,reviewId:randomUUID()},{...stale,force:true}]){
    expect(()=>retirementKey(input)).toThrow()
  }
  expect(()=>bufferedIdentity({...write,byteLength:0})).toThrow()
})
it('requires dispatch and acknowledgement, preserving uncertainty after disconnect',async()=>{
  const query=vi.fn(),db={query} as unknown as Pool
  const provider=vi.fn(async()=>true)
  query.mockResolvedValueOnce({rows:[{allowed:false}]})
  await expect(dispatched(db,key,'complete',provider)).rejects.toThrow()
  expect(provider).not.toHaveBeenCalled()
  query.mockResolvedValue({rows:[{allowed:true}]})
  await expect(dispatched(db,key,'part',async()=>{throw Error('lost')})).rejects.toThrow('lost')
  expect(query).toHaveBeenCalledTimes(2)
  await expect(dispatched(db,key,'begin',provider)).rejects.toThrow()
  expect(provider).toHaveBeenCalledTimes(1)
})
it('checks the journal before receiving bytes and after a body races revocation',async()=>{
  const query=vi.fn().mockResolvedValue({rowCount:0})
  const receive=vi.fn(async()=>bytes)
  const api=objectAuthority({query} as unknown as Pool,{} as never)
  await expect(api.put(write,receive,signal)).rejects.toThrow('STORAGE_OBJECT_REFUSED')
  expect(receive).not.toHaveBeenCalled()
  query.mockResolvedValueOnce({rowCount:1})
  await expect(api.put(write,receive,signal)).rejects.toThrow('STORAGE_OBJECT_REFUSED')
  expect(receive).toHaveBeenCalledTimes(1)
  expect(query).toHaveBeenCalledTimes(3)
})
it('refuses a stale intent revoked during provider measurement',async()=>{
  const row={rowCount:1,rows:[{byteLength:'4'}]}
  const query=vi.fn().mockResolvedValueOnce(row).mockResolvedValueOnce({rows:[{allowed:true}]})
    .mockResolvedValueOnce(row).mockResolvedValueOnce({rowCount:0})
  const removeNative=vi.fn(),stat=vi.fn(async()=>4n)
  const api=retirementAuthority({query} as unknown as Pool,{media:{stat},removeNative} as never)
  await expect(api.retire({...scope,action:'stale',key},signal)).rejects.toThrow('STORAGE_RETIREMENT_BLOCKED')
  expect(stat).toHaveBeenCalledWith(key,true)
  expect(removeNative).not.toHaveBeenCalled()
})
