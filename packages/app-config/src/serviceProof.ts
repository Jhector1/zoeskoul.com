import {createHash,createHmac} from 'node:crypto'

export function wireDigest(body:string){
  return createHash('sha256').update(body).digest('hex')
}
export function serviceProof(audience:'zoeai-v1'|'zoestorage-v1'|'zoehosting-v1'|'zoehosting-delegate-v1',secret:string,method:string,
  path:string,scope:string,bodyDigest:string,time:string,nonce:string){
  return createHmac('sha256',secret).update(JSON.stringify([audience,method,path,scope,bodyDigest,time,nonce])).digest('hex')
}
