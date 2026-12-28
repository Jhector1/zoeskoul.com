import { encryptProviderToken,decryptProviderToken,providerTokenContext } from "./merchant-provider-vault";
const token="sandbox-token_test_12345";
const context={organizationId:"org1",provider:"square",accountRef:"seller1",kind:"access" as const};
beforeEach(()=>{process.env.ZILECOMMERCE_PROVIDER_TOKEN_KEY="11".repeat(32);});
afterEach(()=>{delete process.env.ZILECOMMERCE_PROVIDER_TOKEN_KEY;});
test("encrypts and decrypts with tenant-bound authenticated context",()=>{
  const aad=providerTokenContext(context);const cipher=encryptProviderToken(token,aad);
  expect(cipher).not.toContain(token);expect(decryptProviderToken(cipher,aad)).toBe(token);
  expect(()=>decryptProviderToken(cipher,aad.replace("org1","org2"))).toThrow();
  expect(()=>decryptProviderToken(cipher,aad.replace("access","refresh"))).toThrow();
});
test("rejects missing master key and damaged ciphertext",()=>{
  const aad=providerTokenContext(context);const cipher=encryptProviderToken(token,aad);
  expect(()=>decryptProviderToken(cipher.slice(0,-5)+"AbCde",aad)).toThrow();
  delete process.env.ZILECOMMERCE_PROVIDER_TOKEN_KEY;
  expect(()=>encryptProviderToken(token,aad)).toThrow();
});
