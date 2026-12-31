import {createHash} from 'node:crypto'
import {publicationKey} from '@zoeskoul/build-contracts'
import {PUBLISH_UPLOAD_CHUNK_BYTES,PUBLISH_BUNDLE_BYTES_LIMIT} from './publicationLimits'
export {PUBLISH_UPLOAD_CHUNK_BYTES,PUBLISH_BUNDLE_BYTES_LIMIT} from './publicationLimits'
export const publicationOperationKey=(key:string)=>'publication:'+createHash('sha256').update(key).digest('hex')
const ID=/^[A-Za-z0-9_-]{4,128}$/
const SHA=/^[0-9a-f]{64}$/
export function publicationIdentity(key:string){
  if(typeof key!=='string'||key.length>512)throw Error('STORAGE_PUBLICATION_IDENTITY')
  const [prefix,ownerId,buildProjectId,version,artifactSha256,sha256,...extra]=key.split('/')
  const sourceVersion=Number(version)
  if(prefix!=='published-artifacts'||extra.length||!ID.test(ownerId)||!ID.test(buildProjectId)||!SHA.test(artifactSha256)||!SHA.test(sha256)||
    !Number.isSafeInteger(sourceVersion)||sourceVersion<1||sourceVersion>2147483647||String(sourceVersion)!==version||key!==publicationKey(ownerId,buildProjectId,sourceVersion,artifactSha256,sha256))throw Error('STORAGE_PUBLICATION_IDENTITY')
  return {ownerId,buildProjectId,sourceVersion,artifactSha256,sha256}
}
export function validPublicationLength(n:unknown):n is number{
  return typeof n==='number'&&Number.isSafeInteger(n)&&n>0&&n<=PUBLISH_BUNDLE_BYTES_LIMIT
}
/** Bound actual bytes, verify the exact digest, and withhold the final chunk
 * until EOF, digest and the optional final authority check agree. No full buffer. */
export async function* verifiedPublicationChunks(source:AsyncIterable<Uint8Array>|Iterable<Uint8Array>,sha256:string,byteLength?:number,signal?:AbortSignal,finish?:()=>Promise<void>):AsyncGenerator<Uint8Array>{
  if(!SHA.test(sha256)||(byteLength!==undefined&&!validPublicationLength(byteLength)))throw Error('STORAGE_PUBLICATION_INTEGRITY')
  signal?.throwIfAborted()
  const hash=createHash('sha256');let total=0,tail:Uint8Array|undefined
  for await(const bytes of source){
    signal?.throwIfAborted()
    if(!(bytes instanceof Uint8Array)||total+bytes.byteLength>(byteLength??PUBLISH_BUNDLE_BYTES_LIMIT))throw Error('STORAGE_PUBLICATION_INTEGRITY')
    for(let offset=0;offset<bytes.byteLength;offset+=PUBLISH_UPLOAD_CHUNK_BYTES){
      const chunk=Uint8Array.from(bytes.subarray(offset,offset+PUBLISH_UPLOAD_CHUNK_BYTES))
      total+=chunk.byteLength;hash.update(chunk)
      if(tail){yield tail;signal?.throwIfAborted()}
      tail=chunk
    }
  }
  signal?.throwIfAborted()
  if(!tail||(byteLength!==undefined&&total!==byteLength)||hash.digest('hex')!==sha256)throw Error('STORAGE_PUBLICATION_INTEGRITY')
  await finish?.();signal?.throwIfAborted()
  yield tail
}
