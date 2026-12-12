import "server-only";
import { prisma } from "@zoeskoul/platform-server/prisma";
import { parseNativeCommerceCartCommand } from "./nativeCommerceCart";
import { parseCommerceCheckoutRequest } from "./nativeCommerceCheckout";
import { beginCommerceCheckout, executeCommerceCartCommand, getCommerceProduct, listCommerceProducts } from "./commerceRuntime";
import type { VerifiedCommerceBuyerIp } from "./trustedCommerceBuyerIp";

import {CONTENT_METHODS,type ContentMethod} from "./shopifyContentContract";
import {resolveCommerceProvider} from "./commerceProviderResolver";
import {createBuildSecretStore} from "@zoeskoul/platform-server/security/buildSecretStore";
import {readShopifyPreviewContent} from "./shopifyCommerceRuntimeAdapter";

export type PreviewCommerceMethod =
  | ContentMethod
  | "products.list"
  | "products.get"
  | "cart.get"
  | "cart.add"
  | "cart.update"
  | "cart.remove"
  | "checkout.begin";

function firstValue(
  value:
    unknown,
) {
  if (
    value == null
  ) {
    return null;
  }

  if (
    typeof value ===
    "string"
  ) {
    return value;
  }

  if (
    typeof value ===
      "number" &&
    Number.isSafeInteger(
      value,
    )
  ) {
    return String(
      value,
    );
  }

  return "__invalid__";
}

export async function executePreviewCommerce(
  buildProjectId:
    string,
  method:
    PreviewCommerceMethod,
  input:
    Record<
      string,
      unknown
    >,
  verifiedBuyerIp: VerifiedCommerceBuyerIp | null,
) {
  if(CONTENT_METHODS.includes(method as ContentMethod)){
    const owner=await resolveCommerceProvider(prisma,{buildProjectId,surface:"preview",capability:"catalog"});
    if(owner.provider!=="shopify"||owner.environment!=="test")throw new Error("SHOPIFY_CONTENT_UNAVAILABLE");
    return readShopifyPreviewContent(prisma,{buildProjectId,provider:owner.provider,environment:owner.environment,connection:owner.connection,secretStore:createBuildSecretStore({prisma})},method as ContentMethod,input);
  }
  if (
    method ===
    "products.list"
  ) {

    return listCommerceProducts(
      prisma,
      {
        buildProjectId,
        surface:
          "preview",
        first:
          firstValue(
            input.first,
          ),
      },
    );
  }

  if (
    method ===
    "products.get"
  ) {

    return getCommerceProduct(
      prisma,
      {
        buildProjectId,
        surface:
          "preview",
        id:
          typeof input.id ===
          "string"
            ? input.id
            : null,
        slug:
          typeof input.slug ===
          "string"
            ? input.slug
            : null,
      },
    );
  }

  if (
    method ===
    "checkout.begin"
  ) {
    return beginCommerceCheckout(
      prisma,
      {
        buildProjectId,
        surface:
          "preview",
        request:
          parseCommerceCheckoutRequest(
            input,
          ),
      },
      verifiedBuyerIp,
    );
  }


  const operation =
    method.slice(
      "cart.".length,
    );

  const command =
    parseNativeCommerceCartCommand({
      ...input,
      operation,
    });

  return executeCommerceCartCommand(
    prisma,
    {
      buildProjectId,
      surface:
        "preview",
      command,
    },
    verifiedBuyerIp ?? undefined,
  );
}
