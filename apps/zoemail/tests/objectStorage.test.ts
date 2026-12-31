import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {storage,inventoryStorage} from '../src/objectStorage';
const {query,local}=vi.hoisted(()=>({query:vi.fn(),local:vi.fn()}));
vi.mock('../src/store',()=>({db:()=>({$queryRaw:query})}));
vi.mock('@zoeskoul/storage-core/mail',()=>({mailObjects:local}));
const namespace='a'.repeat(32)+'/zoemail-r2-test';
const token='12345678-1234-4234-8234-123456789abc';
const bytes=Buffer.from('mail worker fixture');
beforeEach(()=>{
  query.mockReset();local.mockReset();
  vi.stubEnv('ZOEMAIL_STORAGE_MODE','remote');
  vi.stubEnv('ZOEMAIL_STORAGE_NAMESPACE',namespace);
  vi.stubEnv('ZOESTORAGE_INTERNAL_URL','http://127.0.0.1:8078');
});
afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals()});
it('refuses an incomplete rollout before reading local credentials',()=>{
  vi.stubEnv('ZOEMAIL_STORAGE_MODE',undefined);
  expect(()=>storage('tenant-a','message')).toThrow('MAIL_STORAGE_CONFIGURATION');
  expect(()=>inventoryStorage('tenant-a')).toThrow('MAIL_STORAGE_CONFIGURATION');
  expect(local).not.toHaveBeenCalled();
});
it('uses tenant database grants and exact bytes without constructing a local R2 port',async()=>{
  query.mockResolvedValue([{token}]);
  const {port}=storage('tenant-a','message');
  const ref=await port.referenceFor(bytes);
  const fetcher=vi.fn().mockResolvedValueOnce(new Response(null,{status:204,headers:{'x-storage-result':'created','x-storage-digest':ref.sha256}}))
    .mockResolvedValueOnce(new Response(Uint8Array.from(bytes),{status:200,headers:{'content-length':String(bytes.length),'x-storage-digest':ref.sha256}}));
  vi.stubGlobal('fetch',fetcher);
  expect(await port.putVerified(ref,bytes)).toBe('created');
  expect(Buffer.from(await port.readVerified(ref))).toEqual(bytes);
  expect(query.mock.calls.map(c=>c.slice(1))).toEqual(['put','read'].map(op=>['tenant-a',ref.objectKey,namespace,'message',ref.sha256,ref.byteLength,op]));
  expect(fetcher.mock.calls.map(c=>c[0])).toEqual(['http://127.0.0.1:8078/v1/mail/put','http://127.0.0.1:8078/v1/mail/read']);
  expect(fetcher.mock.calls[0]![1].headers['x-storage-mail-grant']).toBe(token);
  expect(local).not.toHaveBeenCalled();
});
it('denies foreign identity, invalid bytes, absent grant and failed transport without fallback',async()=>{
  const {port}=storage('tenant-a','message');
  const ref=await port.referenceFor(bytes);
  const foreign=await storage('tenant-b','message').port.referenceFor(bytes);
  const fetcher=vi.fn().mockRejectedValue(Error('offline'));
  vi.stubGlobal('fetch',fetcher);
  await expect(port.readVerified(foreign)).rejects.toThrow();
  await expect(port.putVerified(ref,Buffer.alloc(bytes.length))).rejects.toThrow();
  expect(query).not.toHaveBeenCalled();
  query.mockResolvedValueOnce([{token:null}]);
  await expect(port.readVerified(ref)).rejects.toThrow();
  expect(fetcher).not.toHaveBeenCalled();
  query.mockResolvedValueOnce([{token}]);
  await expect(port.readVerified(ref)).rejects.toThrow();
  expect(local).not.toHaveBeenCalled();
});
it('fails closed on invalid remote configuration; local mode remains explicit compatibility',()=>{
  vi.stubEnv('ZOEMAIL_STORAGE_NAMESPACE','wrong');
  expect(()=>storage('tenant-a','message')).toThrow();
  vi.stubEnv('ZOEMAIL_STORAGE_NAMESPACE',namespace);
  vi.stubEnv('ZOESTORAGE_INTERNAL_URL','https://untrusted.example');
  expect(()=>storage('tenant-a','message')).toThrow();
  vi.stubEnv('ZOEMAIL_STORAGE_MODE','unknown');
  expect(()=>storage('tenant-a','message')).toThrow();
  expect(local).not.toHaveBeenCalled();
  vi.stubEnv('ZOEMAIL_STORAGE_MODE','local');
  storage('tenant-a','message');
  expect(local).toHaveBeenCalledOnce();
});

it('uses listing and byte-audit grants without a local credential or returning payload bytes',async()=>{
  query.mockResolvedValue([{token}]);
  const ref=await storage('tenant-a','message').port.referenceFor(bytes);
  const port=inventoryStorage('tenant-a');
  const listing=JSON.stringify([{key:ref.objectKey,bytes:ref.byteLength}]);
  const fetcher=vi.fn().mockResolvedValueOnce(new Response(listing,{headers:{'content-type':'application/json','content-length':String(Buffer.byteLength(listing))}}))
    .mockResolvedValueOnce(new Response(null,{status:204,headers:{'x-storage-digest':ref.sha256}}));
  vi.stubGlobal('fetch',fetcher);
  expect(await port.inventory()).toEqual(JSON.parse(listing));
  await port.verify('message',ref);
  expect(query.mock.calls.map(c=>c.slice(1))).toEqual([['tenant-a',namespace],['tenant-a',ref.objectKey,namespace,'message',ref.sha256,ref.byteLength,'audit']]);
  expect(fetcher.mock.calls.map(c=>c[0])).toEqual(['http://127.0.0.1:8078/v1/mail/inventory','http://127.0.0.1:8078/v1/mail/audit']);
  fetcher.mockRejectedValue(Error('offline'));
  await expect(port.inventory()).rejects.toThrow();
  expect(local).not.toHaveBeenCalled();
});
