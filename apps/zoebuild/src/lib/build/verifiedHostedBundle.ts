import {createHash} from "node:crypto";
import { ZOEBUILD_HOSTING_LIMITS } from "@zoeskoul/build-executor-contracts";

const LIMIT=ZOEBUILD_HOSTING_LIMITS.publicationObjectBytes;
const CHUNK=64*1024;
const HEX=/^[a-f0-9]{64}$/;
const PROOF=Symbol("verified-hosted-bundle");
const hash=(bytes:Uint8Array)=>createHash("sha256").update(bytes).digest("hex");
export type HostedBundleStore={
  read(key:string):Promise<Uint8Array|null|undefined>;
  readChunks?(key:string,signal?:AbortSignal):AsyncIterable<Uint8Array>;
};
function need(value:unknown):asserts value{if(!value)throw Error("HOSTED_BUNDLE_INTEGRITY_INVALID");}
function checkSignal(signal?:AbortSignal){if(signal?.aborted)throw Error("HOSTED_BUNDLE_STREAM_CANCELLED");}

// A proof is created only after reading and hashing the exact private object.
// Its source is not a caller-provided URL or a browser-controlled descriptor.
// Every subsequent transfer independently verifies length and digest again.
export class VerifiedHostedBundle {
  readonly #source:(signal?:AbortSignal)=>AsyncIterable<Uint8Array>;
  private constructor(proof:symbol,readonly byteLength:number,readonly sha256:string,source:(signal?:AbortSignal)=>AsyncIterable<Uint8Array>){
    need(proof===PROOF);this.#source=source;Object.freeze(this);
  }
  static is(value:unknown):value is VerifiedHostedBundle{return typeof value==="object"&&value!==null&&#source in value;}
  static async read(store:HostedBundleStore,key:string,sha256:string):Promise<VerifiedHostedBundle>{
    need(HEX.test(sha256)&&key.endsWith('/'+sha256)&&store.readChunks);
    const read=store.readChunks.bind(store);
    const source=(signal?:AbortSignal)=>read(key,signal);
    const digest=createHash("sha256");let length=0;
    for await(const chunk of source()){
      need(chunk instanceof Uint8Array);length+=chunk.byteLength;need(length<=LIMIT);digest.update(chunk);
    }
    need(length>0&&digest.digest("hex")===sha256);
    return new VerifiedHostedBundle(PROOF,length,sha256,source);
  }
  async *chunks(signal?:AbortSignal):AsyncGenerator<Uint8Array>{
    checkSignal(signal);
    const digest=createHash("sha256");let length=0;
    // Withhold the final nonempty chunk until EOF, length and digest agree.
    // A remote receiver cannot obtain a complete frame on corruption/truncation.
    let tail:Uint8Array|undefined;
    for await(const data of this.#source(signal)){
      checkSignal(signal);need(data instanceof Uint8Array);
      need(length+data.byteLength<=this.byteLength);
      for(let offset=0;offset<data.byteLength;offset+=CHUNK){
        const chunk=Uint8Array.from(data.subarray(offset,offset+CHUNK));
        length+=chunk.byteLength;digest.update(chunk);
        if(tail){yield tail;checkSignal(signal);}
        tail=chunk;
      }
    }
    checkSignal(signal);need(tail&&length===this.byteLength&&digest.digest("hex")===this.sha256);
    yield tail;
  }
}
export type HostedBundle=Uint8Array|VerifiedHostedBundle;
export function matchesHostedBundle(bundle:HostedBundle,sha256:string):boolean{
  return Number.isSafeInteger(bundle.byteLength)&&bundle.byteLength>0&&bundle.byteLength<=LIMIT&&
    (VerifiedHostedBundle.is(bundle)?bundle.sha256===sha256:bundle instanceof Uint8Array&&hash(bundle)===sha256);
}
/** Byte-array compatibility is only for existing internal callers/test ports. */
export async function readVerifiedHostedBundle(store:HostedBundleStore,key:string,sha256:string):Promise<HostedBundle|null>{
  if(store.readChunks)return VerifiedHostedBundle.read(store,key,sha256);
  const bytes=await store.read(key);if(!bytes)return null;
  need(matchesHostedBundle(bytes,sha256));return bytes;
}
export function snapshotHostedBundle(bundle:HostedBundle):HostedBundle{
  return VerifiedHostedBundle.is(bundle)?bundle:Buffer.from(bundle);
}
export async function* streamHostedBundle(bundle:HostedBundle,signal:AbortSignal):AsyncGenerator<Uint8Array>{
  checkSignal(signal);
  if(VerifiedHostedBundle.is(bundle)){yield* bundle.chunks(signal);return;}
  for(let i=0;i<bundle.byteLength;i+=CHUNK){checkSignal(signal);yield bundle.subarray(i,i+CHUNK);}
  checkSignal(signal);
}
