import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@zoeskoul/db";
import type { BuildSecretStore } from "@zoeskoul/platform-server/security/buildSecretStore";
import type { CommerceProviderExecutionContext } from "./commerceRuntimeRegistry";
import {
  executeShopifyCommerceCartCommand,
  getShopifyCommerceProduct,
  listShopifyCommerceProducts,
  readShopifyPreviewContent,
} from "./shopifyCommerceRuntimeAdapter";

const mock = vi.hoisted(() => ({
  resolve: vi.fn(),
  catalogList: vi.fn(),
  catalogGet: vi.fn(),
  bridgeCreate: vi.fn(),
  bridgeRead: vi.fn(),
  bridgeAdd: vi.fn(),
  bridgeUpdate: vi.fn(),
  bridgeRemove: vi.fn(),
}));
vi.mock("./shopifyStorefrontGraphql", () => ({
  createShopifyStorefrontGraphql: mock.resolve,
}));
import {sharedShopifyTestFixture} from "./sharedShopifyTestFixture";
vi.mock("./shopifyStorefrontCatalog", () => ({
  createShopifyStorefrontCatalog: vi.fn(() => ({
    listProducts: mock.catalogList, getProduct: mock.catalogGet,
  })),
}));
vi.mock("./shopifyStorefrontCart", () => ({
  createShopifyStorefrontCart: vi.fn(() => ({})),
}));
vi.mock("./shopifyOpaqueCartBridge", () => ({
  createShopifyOpaqueCartBridge: vi.fn(() => ({
    create: mock.bridgeCreate, read: mock.bridgeRead, add: mock.bridgeAdd,
    update: mock.bridgeUpdate, remove: mock.bridgeRemove,
  })),
}));

const PRODUCT = "gid://shopify/Product/23";
const VARIANT = "gid://shopify/ProductVariant/32";
const IP = "198.51.100.25";
const CART_TOKEN = "opaque-zoebuild-cart-token";
const cartSnapshot = {
  cartToken: CART_TOKEN, currency: "USD", totalQuantity: 1, subtotalMinor: 1250,
  items: [{ merchandiseId: VARIANT, quantity: 1, title: "Tote", variantTitle: "Standard",
    sku: "SKU", unitPriceMinor: 1250, lineTotalMinor: 1250 }],
};

function setup() {
  const f=sharedShopifyTestFixture({projectId:"project-1",storeId:"store-1",connectionId:"connection-1",hostname:"sandbox-shop.myshopify.com"});
  const commerceStore = { findUnique: vi.fn(async () => ({ id: "store-1", status: "active" })) };
  const commerceProviderConnection=f.client.commerceProviderConnection;
  const secretStore={read:vi.fn()} as unknown as BuildSecretStore;
  const client=Object.assign(f.client,{commerceStore}) as unknown as PrismaClient;
  const context: CommerceProviderExecutionContext={buildProjectId:"project-1",provider:"shopify",environment:"test",secretStore,connection:{id:"connection-1",externalAccountRef:"binding-1",credentialsSecretRef:null,webhookSecretRef:null,config:null}};
  return {...f,client,context,commerceStore,commerceProviderConnection,secretStore};
}

beforeEach(() => {
  vi.resetAllMocks();
  mock.resolve.mockReturnValue({ execute: vi.fn() });
  mock.catalogList.mockResolvedValue([{ id: PRODUCT }]);
  mock.catalogGet.mockResolvedValue({ id: PRODUCT });
  for (const method of [mock.bridgeCreate, mock.bridgeRead, mock.bridgeAdd, mock.bridgeUpdate, mock.bridgeRemove]) {
    method.mockResolvedValue(cartSnapshot);
  }
});

afterEach(()=>vi.unstubAllEnvs());

describe("shared Shopify commerce runtime adapter", () => {
  it("derives shop identity from the encrypted shared installation and uses the exact test environment", async () => {
    const fixture = setup();
    await expect(listShopifyCommerceProducts(fixture.client,
      { buildProjectId: "project-1", surface: "preview", first: "2" }, fixture.context))
      .resolves.toEqual([{ id: PRODUCT }]);
    expect(fixture.findBinding).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({buildProjectId:"project-1",environment:"test",installation:expect.objectContaining({applicationId:"synthetic-app",status:"active"})})}));
    expect(fixture.secretStore.read).not.toHaveBeenCalled();
    expect(mock.catalogList).toHaveBeenCalledWith("2");
  });

  it("rejects live surface and mismatched project before any credential read", async () => {
    const fixture = setup();
    await expect(getShopifyCommerceProduct(fixture.client,
      { buildProjectId: "project-1", surface: "published", id: PRODUCT }, fixture.context))
      .rejects.toMatchObject({ code: "SHOPIFY_COMMERCE_RUNTIME_UNAVAILABLE" });
    await expect(listShopifyCommerceProducts(fixture.client,
      { buildProjectId: "another-project", surface: "preview" }, fixture.context))
      .rejects.toMatchObject({ code: "SHOPIFY_COMMERCE_RUNTIME_UNAVAILABLE" });
    expect(fixture.commerceStore.findUnique).not.toHaveBeenCalled();
  });

  it("rejects a store which is not available for the selected surface", async () => {
    const fixture = setup();
    fixture.commerceStore.findUnique.mockResolvedValueOnce({ id: "store-1", status: "disabled" });
    await expect(listShopifyCommerceProducts(fixture.client,
      { buildProjectId: "project-1", surface: "preview" }, fixture.context))
      .rejects.toMatchObject({ code: "SHOPIFY_COMMERCE_RUNTIME_UNAVAILABLE" });
    expect(mock.resolve).not.toHaveBeenCalled();
  });

  it("rejects stale or disconnected provider connections", async () => {
    const fixture = setup();
    fixture.connection.status="disconnected";
    await expect(listShopifyCommerceProducts(fixture.client,
      {buildProjectId:"project-1",surface:"preview"},fixture.context)).rejects.toThrow("SHOPIFY_SHARED_COMMERCE_BINDING_UNAVAILABLE");
    expect(mock.catalogList).not.toHaveBeenCalled();
  });

  it("rejects a mismatched shop identity in the encrypted shared installation",async()=>{
    const fixture=setup();fixture.record.shopHostname="other.myshopify.com";
    await expect(listShopifyCommerceProducts(fixture.client,
      {buildProjectId:"project-1",surface:"preview"},fixture.context)).rejects.toThrow("SHOPIFY_SHARED_INSTALLATION_UNAVAILABLE");
    expect(mock.catalogList).not.toHaveBeenCalled();expect(mock.resolve).not.toHaveBeenCalled();
  });

  it("maps the opaque cart token onto the neutral cart ID without remote identifiers", async () => {
    const fixture = setup();
    const result = await executeShopifyCommerceCartCommand(fixture.client, {
      buildProjectId: "project-1", surface: "preview",
      command: { operation: "add", merchandiseId: VARIANT, quantity: 1 },
    }, fixture.context, { buyerIp: IP });
    expect(result).toEqual({
      id: CART_TOKEN, currency: "USD", totalQuantity: 1, subtotalMinor: 1250,
      items: cartSnapshot.items,
    });
    expect(mock.bridgeCreate).toHaveBeenCalledWith({
      merchandiseId: VARIANT, quantity: 1, buyerIp: IP,
    });
    expect(JSON.stringify(result)).not.toContain("remoteCartId");
    expect(JSON.stringify(result)).not.toContain("checkoutUrl");
  });

  it("dispatches read/add/update/remove by opaque token with a trusted buyer IP", async () => {
    const fixture = setup();
    const call = (command: Parameters<typeof executeShopifyCommerceCartCommand>[1]["command"]) =>
      executeShopifyCommerceCartCommand(fixture.client, {
        buildProjectId: "project-1", surface: "preview", command,
      }, fixture.context, { buyerIp: IP });
    await call({ operation: "get", cartId: CART_TOKEN });
    await call({ operation: "add", cartId: CART_TOKEN, merchandiseId: VARIANT, quantity: 2 });
    await call({ operation: "update", cartId: CART_TOKEN, merchandiseId: VARIANT, quantity: 3 });
    await call({ operation: "remove", cartId: CART_TOKEN, merchandiseId: VARIANT });
    expect(mock.bridgeRead).toHaveBeenCalledWith({ cartToken: CART_TOKEN, buyerIp: IP });
    expect(mock.bridgeAdd).toHaveBeenCalledWith({ cartToken: CART_TOKEN, merchandiseId: VARIANT, quantity: 2, buyerIp: IP });
    expect(mock.bridgeUpdate).toHaveBeenCalledWith({ cartToken: CART_TOKEN, merchandiseId: VARIANT, quantity: 3, buyerIp: IP });
    expect(mock.bridgeRemove).toHaveBeenCalledWith({ cartToken: CART_TOKEN, merchandiseId: VARIANT, buyerIp: IP });
  });

  it("rejects untrusted or absent buyer IP without accessing the database", async () => {
    const fixture = setup();
    await expect(executeShopifyCommerceCartCommand(fixture.client,
      { buildProjectId: "project-1", surface: "preview", command: { operation: "get", cartId: CART_TOKEN } },
      fixture.context, { buyerIp: "not-an-ip" }))
      .rejects.toMatchObject({ code: "SHOPIFY_COMMERCE_RUNTIME_UNAVAILABLE" });
    expect(fixture.commerceStore.findUnique).not.toHaveBeenCalled();
  });
});


it("fences Storefront content reads on the exact credential binding after provider response",async()=>{
 const f=setup();
 Object.assign(f.client,{commerceProviderRoute:{findUnique:vi.fn(async()=>({provider:"shopify",connectionId:"connection-1",connection:{...f.context.connection,storeId:"store-1",provider:"shopify",environment:"test",status:"active"}}))}});
 const data={collections:{nodes:[{id:"gid://shopify/Collection/1",handle:"bags",title:"Bags",description:null,image:null}],pageInfo:{hasNextPage:false,endCursor:null}}};
 const execute=vi.fn(async()=>data);mock.resolve.mockReturnValue({execute});
 expect(await readShopifyPreviewContent(f.client,f.context,"collections.list",{first:5})).toMatchObject({nodes:[{handle:"bags"}]});
 execute.mockImplementationOnce(async()=>{f.state.revision++;return data;});
 await expect(readShopifyPreviewContent(f.client,f.context,"collections.list",{first:5})).rejects.toThrow("SHOPIFY_SHARED_INSTALLATION_UNAVAILABLE");
 expect(mock.resolve).toHaveBeenCalledWith(expect.objectContaining({shopHostname:"sandbox-shop.myshopify.com",environment:"test",publicToken:"synthetic-storefront-token"}));
});
