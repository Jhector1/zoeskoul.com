/** Short-lived byte reuse for repeated detached authority attestations only.
 * Every caller must independently reload authorized manifest/catalog metadata,
 * verify exact length and SHA-256 and recheck current owner/revision. This is
 * not an authorization cache. Initial read always goes to object storage.
 * A verified attest-only miss may seed a shorter cache window for its paired
 * post-update attestation, without sharing bytes across revisions. */
type Reader = (key:string)=>Promise<Uint8Array|null>;
export function createPreviewAuthorityMediaCache({maxBytes=32*1024*1024,maxEntries=64,ttlMs=60_000,attestTtlMs=10_000,now=Date.now}={}) {
  const entries=new Map<string,{bytes:Uint8Array;expires:number}>();
  let used=0;
  // Conservative process-wide fence: any fresh read invalidation during an
  // attest operation prevents that operation from publishing older bytes.
  let freshReadEpoch=0;
  function remove(key:string) {const entry=entries.get(key);if(entry){used-=entry.bytes.byteLength;entries.delete(key);}}
  function prune(){for(const [key,entry] of entries)if(entry.expires<=now())remove(key);}
  return {
    begin(scope:{ownerId:string;buildProjectId:string;sourceVersion:number},mode:"read"|"attest",read:Reader) {
      const pending=new Map<string,{bytes:Uint8Array;readAt:number}>();
      const startedEpoch=freshReadEpoch;
      let pendingBytes=0;
      let cacheHits=0, r2Reads=0, r2Bytes=0;
      const scopeKey=(key:string)=>JSON.stringify([scope.ownerId,scope.buildProjectId,scope.sourceVersion,key]);
      return {
        async readObject(key:string):Promise<Uint8Array|null>{
          prune();
          const identity=scopeKey(key);
          if(mode==="attest") {const entry=entries.get(identity);if(entry){cacheHits++;return Uint8Array.from(entry.bytes);}}
          else { freshReadEpoch++; remove(identity); } // Fresh reads never use cached bytes.
          r2Reads++;
          let bytes:Uint8Array|null;
          try { bytes=await read(key); }
          finally { if(mode==="read"){freshReadEpoch++;remove(identity);} }
          r2Bytes+=bytes?.byteLength??0;
          if(bytes&&bytes.byteLength<=maxBytes&&pending.size<maxEntries&&pendingBytes+bytes.byteLength<=maxBytes&&!pending.has(identity)){
            pending.set(identity,{bytes:Uint8Array.from(bytes),readAt:now()});pendingBytes+=bytes.byteLength;
          }
          return bytes;
        },
        stats:()=>({cacheHits,r2Reads,r2Bytes}),
        // Invoke ONLY after all binary integrity, manifest and head checks passed.
        // Hits are never staged or refreshed; only newly fetched bytes are eligible.
        commitVerifiedRead(){
          prune();
          if(mode==="attest"&&startedEpoch!==freshReadEpoch){pending.clear();pendingBytes=0;return;}
          for(const [identity,{bytes,readAt}] of pending){
            if(mode==="attest"&&entries.has(identity))continue;
            const expires=mode==="read"?now()+ttlMs:readAt+Math.min(ttlMs,attestTtlMs);
            if(expires<=now())continue;
            remove(identity);
            while(entries.size && (entries.size>=maxEntries||used+bytes.byteLength>maxBytes))remove(entries.keys().next().value!);
            entries.set(identity,{bytes,expires});used+=bytes.byteLength;
          }
          pending.clear();pendingBytes=0;
        },
      };
    },
  };
}
