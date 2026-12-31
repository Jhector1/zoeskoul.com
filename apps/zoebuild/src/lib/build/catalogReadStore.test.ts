import {createHash} from 'node:crypto';
import {afterEach,it,expect,vi} from 'vitest';
import {createZoeBuildCatalogReadStore} from './catalogReadStore';
const fake=vi.hoisted(()=>({local:vi.fn(()=>{throw Error('unexpected local credentials');})}));
vi.mock('./cloudflareR2MediaServer',()=>({createZoeBuildPrivateR2ObjectStore:fake.local,createZoeBuildPrivateR2VariantStore:fake.local}));
const scope={ownerId:'owner',buildProjectId:'site'},bytes=Buffer.from('fixture'),digest=createHash('sha256').update(bytes).digest('hex');
const key='project-media/owner/site/asset_fixture/'+digest;
afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals();fake.local.mockClear();});
it('binds ready catalog reads to the owner/project without constructing direct credentials',async()=>{
 vi.stubEnv('ZOESTORAGE_INTERNAL_URL','http://zoestorage:8078');vi.stubEnv('ZOESTORAGE_BUILD_SECRET','a'.repeat(64));vi.stubEnv('ZOESTORAGE_AI_SECRET','b'.repeat(64));
 vi.stubGlobal('fetch',async(url:string,init:RequestInit)=>{
  expect(url).toBe('http://zoestorage:8078/v1/catalog/read');
  expect(JSON.parse(String(init.body))).toEqual({...scope,kind:'original',key});
  return new Response(Uint8Array.from(bytes),{headers:{'content-length':String(bytes.length),'x-storage-digest':digest}});
 });
 const store=createZoeBuildCatalogReadStore(scope);
 expect(await store.read(key)).toEqual(bytes);
 await expect(store.read(key.replace('/owner/','/foreign/'))).rejects.toThrow();
 await expect(store.putIfAbsent({key,bytes,sha256:digest,mimeType:'image/png'})).rejects.toThrow();
 vi.stubGlobal('fetch',async()=>new Response(null,{status:503}));
 await expect(store.read(key)).rejects.toThrow();expect(fake.local).not.toHaveBeenCalled();
});
