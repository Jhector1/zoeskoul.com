import {describe, expect, it} from "vitest";
import {containsConnectorCapabilities, normalizedConnectorCapabilities, openConnectorCredential, sealConnectorCredential, validInstallationIdentity, type InstallationIdentity} from "./connectorInstallationEnvelope";
const identity: InstallationIdentity = {id:"installation-1",ownerId:"owner-1",connectorId:"shopify",applicationId:"app-1",externalResourceId:"store-1",environment:"test"};
const key = Buffer.alloc(32, 7);
const secret = {accessToken:"synthetic-token",refreshToken:"synthetic-refresh"};
describe("shared connector credential authority envelope", () => {
  it("round trips with no plaintext in its persisted envelope", () => {
    const e = sealConnectorCredential(key,identity,1,secret);
    expect(JSON.stringify(e)).not.toContain(secret.accessToken);
    expect(openConnectorCredential(key,identity,1,e)).toEqual(secret);
  });
  it("uses independent random nonces", () => {
    expect(sealConnectorCredential(key,identity,1,secret).nonce).not.toEqual(sealConnectorCredential(key,identity,1,secret).nonce);
  });
  for (const [name, changed] of Object.entries({id:{id:"installation-2"},owner:{ownerId:"owner-2"},connector:{connectorId:"stripe"},application:{applicationId:"app-2"},resource:{externalResourceId:"store-2"},environment:{environment:"live" as const}})) {
    it(`denies substitution of ${name}`, () => expect(() => openConnectorCredential(key,{...identity,...changed},1,sealConnectorCredential(key,identity,1,secret))).toThrow("CONNECTOR_CREDENTIAL_UNAVAILABLE"));
  }
  it("denies an older revision and wrong key", () => {
    const e = sealConnectorCredential(key,identity,2,secret);
    expect(() => openConnectorCredential(key,identity,1,e)).toThrow();
    expect(() => openConnectorCredential(Buffer.alloc(32,8),identity,2,e)).toThrow();
  });
  it("denies tampering and unsupported versions", () => {
    const e = sealConnectorCredential(key,identity,1,secret);
    expect(() => openConnectorCredential(key,identity,1,{...e,tag:Buffer.alloc(16).toString("base64url")})).toThrow();
    expect(() => openConnectorCredential(key,identity,1,{...e,version:2})).toThrow();
    expect(() => openConnectorCredential(key,identity,1,{...e,token:"unexpected"})).toThrow();
  });
  it("denies malformed identity and oversized credentials", () => {
    expect(validInstallationIdentity({...identity,externalResourceId:"a b"})).toBe(false);
    expect(() => sealConnectorCredential(key,identity,0,secret)).toThrow();
    expect(() => sealConnectorCredential(key,identity,1,{big:"x".repeat(70000)})).toThrow();
  });
  it("requires explicit granted capabilities", () => {
    expect(containsConnectorCapabilities(["catalog","checkout"],["catalog"])).toBe(true);
    expect(containsConnectorCapabilities(["catalog"],["checkout"])).toBe(false);
    expect(normalizedConnectorCapabilities(["checkout","catalog"])).toEqual(["catalog","checkout"]);
    expect(() => normalizedConnectorCapabilities(["catalog","catalog"])).toThrow();
    expect(() => normalizedConnectorCapabilities(["*"])).toThrow();
  });
});
