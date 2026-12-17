/** Incremental SHA-256 for non-secret file integrity. WebCrypto digest does not
 * accept streams; this keeps memory bounded. Server independently verifies SHA-256.
 * FIPS 180-4 compression, tested against node:crypto across block boundaries. */
const K=new Uint32Array([
 0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
 0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
 0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
 0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
 0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
 0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
 0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
 0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2]);
const r=(n:number,b:number)=>(n>>>b)|(n<<(32-b));
export class ProjectUploadDigest{
 private state=new Uint32Array([0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19]);
 private tail=new Uint8Array(64);private words=new Uint32Array(64);private used=0;private length=0;private finished=false;
 private block(bytes:Uint8Array,offset:number){
  const w=this.words,h=this.state;
  for(let i=0;i<16;i++){const j=offset+4*i;w[i]=(bytes[j]!<<24)|(bytes[j+1]!<<16)|(bytes[j+2]!<<8)|bytes[j+3]!;}
  for(let i=16;i<64;i++){const x=w[i-15]!,y=w[i-2]!;w[i]=(w[i-16]!+(r(x,7)^r(x,18)^(x>>>3))+w[i-7]!+(r(y,17)^r(y,19)^(y>>>10)))>>>0;}
  let a=h[0]!,b=h[1]!,c=h[2]!,d=h[3]!,e=h[4]!,f=h[5]!,g=h[6]!,z=h[7]!;
  for(let i=0;i<64;i++){
   const t1=(z+(r(e,6)^r(e,11)^r(e,25))+((e&f)^(~e&g))+K[i]!+w[i]!)>>>0;
   const t2=((r(a,2)^r(a,13)^r(a,22))+((a&b)^(a&c)^(b&c)))>>>0;
   z=g;g=f;f=e;e=(d+t1)>>>0;d=c;c=b;b=a;a=(t1+t2)>>>0;
  }
  h[0]=(h[0]!+a)>>>0;h[1]=(h[1]!+b)>>>0;h[2]=(h[2]!+c)>>>0;h[3]=(h[3]!+d)>>>0;h[4]=(h[4]!+e)>>>0;h[5]=(h[5]!+f)>>>0;h[6]=(h[6]!+g)>>>0;h[7]=(h[7]!+z)>>>0;
 }
 update(bytes:Uint8Array){
  if(this.finished||!Number.isSafeInteger(this.length+bytes.length))throw Error("UPLOAD_DIGEST_INVALID");
  this.length+=bytes.length;let offset=0;
  if(this.used){const count=Math.min(64-this.used,bytes.length);this.tail.set(bytes.subarray(0,count),this.used);this.used+=count;offset=count;if(this.used===64){this.block(this.tail,0);this.used=0;}}
  while(offset+64<=bytes.length){this.block(bytes,offset);offset+=64;}
  if(offset<bytes.length){this.tail.set(bytes.subarray(offset),0);this.used=bytes.length-offset;}
  return this;
 }
 hex(){
  if(this.finished)throw Error("UPLOAD_DIGEST_FINISHED");this.finished=true;
  const padding=new Uint8Array(this.used<56?64:128);padding.set(this.tail.subarray(0,this.used));padding[this.used]=0x80;
  new DataView(padding.buffer).setBigUint64(padding.length-8,BigInt(this.length)*8n);
  for(let i=0;i<padding.length;i+=64)this.block(padding,i);
  return Array.from(this.state,n=>n.toString(16).padStart(8,"0")).join("");
 }
}
export async function digestProjectUpload(file:Blob,signal:AbortSignal,onBytes?:(bytes:number)=>void){
 const hash=new ProjectUploadDigest();
 for(let start=0;start<file.size;start+=1024*1024){signal.throwIfAborted();const bytes=new Uint8Array(await file.slice(start,start+1024*1024).arrayBuffer());signal.throwIfAborted();hash.update(bytes);onBytes?.(start+bytes.length);}
 return hash.hex();
}
/** Stable replay identity is scoped again to the authenticated owner on the server. */
export function projectUploadReplayId(project:string,folder:string|null,name:string,size:number,sha256:string,attempt=0){
 const h=new ProjectUploadDigest().update(new TextEncoder().encode(JSON.stringify(["zoe-upload-v1",project,folder,name,size,sha256,attempt]))).hex();
 return `${h.slice(0,8)}-${h.slice(8,12)}-4${h.slice(13,16)}-8${h.slice(17,20)}-${h.slice(20,32)}`;
}
