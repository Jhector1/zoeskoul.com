import { configureStore } from "@/lib/billing/merchantPayment";
import {ShopifyMutationJournalError} from "@/lib/commerce/shopifyMutationJournal";
import {
  NextResponse,
} from "next/server";

import {
  BuildAccessError,
  getBuildProjectCommand,
} from "@zoeskoul/build-application";

import {
  enforceSameOriginPost,
  readJsonSafe,
} from "@zoeskoul/platform-server/http";

import {
  prisma,
} from "@zoeskoul/platform-server/prisma";

import {
  BuildSecretStoreError,
  createBuildSecretStore,
} from "@zoeskoul/platform-server/security/buildSecretStore";

import {
  rateLimit,
} from "@zoeskoul/platform-server/security/ratelimit";

import {
  loadCurrentBuildAccessSnapshot,
} from "@/lib/build/currentBuildAccess";

import {
  createPrismaBuildProjectReader,
} from "@/lib/build/readBuildProjects";

import {
  CommerceProviderConnectionAdapterError,
  getCommerceProviderConnectionAdapter,
  supportsCommerceProviderConnectionEnvironment,
} from "@/lib/commerce/commerceProviderConnectionRegistry";

import type {
  CommerceProviderEnvironment,
} from "@/lib/commerce/nativeCommerceProvider";

export const runtime =
  "nodejs";

export const dynamic =
  "force-dynamic";

function json(
  requestId:
    string,
  body:
    Record<
      string,
      unknown
    >,
  status =
    200,
) {
  const response =
    NextResponse.json(
      {
        ...body,
        requestId,
      },
      {
        status,
      },
    );

  response.headers.set(
    "Cache-Control",
    "no-store, max-age=0",
  );

  response.headers.set(
    "X-Request-Id",
    requestId,
  );

  return response;
}

function record(
  value:
    unknown,
): Record<
  string,
  unknown
> | null {
  return (
    value &&
    typeof value ===
      "object" &&
    !Array.isArray(
      value,
    )
  )
    ? value as
        Record<
          string,
          unknown
        >
    : null;
}

function environmentValue(
  value:
    unknown,
):
  CommerceProviderEnvironment |
  null {
  return value ===
    "test" ||
    value ===
      "live"
    ? value
    : null;
}

async function authorizeProject(
  buildProjectId:
    string,
  request:
    Request,
) {
  const access =
    await loadCurrentBuildAccessSnapshot(
      request,
    );

  if (!access.userId) {
    return {
      access,
      project:
        null,
      error:
        "auth" as const,
    };
  }

  const project =
    await getBuildProjectCommand({
      access,
      buildProjectId,
      reader:
        createPrismaBuildProjectReader(
          prisma,
        ),
    });

  return {
    access,
    project,
    error:
      project
        ? null
        : "not-found" as const,
  };
}

type RouteContext =
  Readonly<{
    params:
      Promise<{
        buildProjectId:
          string;
        provider:
          string;
      }>;
  }>;

async function mutateConnection(
  action:
    "connect" |
    "disconnect",
  request:
    Request,
  ctx:
    RouteContext,
) {
  const requestId =
    crypto.randomUUID();

  if (
    !enforceSameOriginPost(
      request,
    )
  ) {
    return json(
      requestId,
      {
        ok:
          false,
        code:
          "BUILD_FORBIDDEN",
        message:
          "Forbidden.",
      },
      403,
    );
  }

  const {
    buildProjectId,
    provider: rawProvider,
  } =
    await ctx.params;

  const provider =
    rawProvider
      .trim();

  try {
    const authorization =
      await authorizeProject(
        buildProjectId,
        request,
      );

    const userId =
      authorization
        .access
        .userId ??
      "";

    if (
      authorization.error ===
        "auth" ||
      !userId
    ) {
      return json(
        requestId,
        {
          ok:
            false,
          code:
            "BUILD_AUTH_REQUIRED",
          message:
            "Unauthorized.",
        },
        401,
      );
    }

    if (
      authorization.error ===
        "not-found"
    ) {
      return json(
        requestId,
        {
          ok:
            false,
          code:
            "BUILD_PROJECT_NOT_FOUND",
          message:
            "Project not found.",
        },
        404,
      );
    }

    const adapter =
      getCommerceProviderConnectionAdapter(
        provider,
      );

    if (!adapter) {
      return json(
        requestId,
        {
          ok:
            false,
          code:
            "COMMERCE_PROVIDER_CONNECTION_ADAPTER_UNAVAILABLE",
          message:
            "This commerce provider does not have an executable connection adapter.",
        },
        409,
      );
    }

    const limited =
      await rateLimit(
        `zoebuild-commerce-provider-connection:${userId}:${buildProjectId}:${provider}`,
        {
          bucket:
            "zoebuild-commerce-provider-connection",
          limit:
            20,
          window:
            "1 h",
        },
      ).catch(
        () =>
          null,
      );

    if (!limited) {
      return json(
        requestId,
        {
          ok:
            false,
          code:
            "BUILD_SERVICE_UNAVAILABLE",
          message:
            "Service unavailable.",
        },
        503,
      );
    }

    if (!limited.ok) {
      const response =
        json(
          requestId,
          {
            ok:
              false,
            code:
              "BUILD_RATE_LIMITED",
            message:
              "Too many commerce provider connection requests.",
          },
          429,
        );

      response.headers.set(
        "Retry-After",
        String(
          Math.max(
            1,
            Math.ceil(
              (
                limited.resetMs -
                Date.now()
              ) /
                1000,
            ),
          ),
        ),
      );

      return response;
    }

    const body =
      record(
        await readJsonSafe(
          request,
        ),
      ) ??
      {};

    const environment =
      environmentValue(
        body.environment,
      );

    if (!environment) {
      return json(
        requestId,
        {
          ok:
            false,
          code:
            "COMMERCE_PROVIDER_CONNECTION_ENVIRONMENT_INVALID",
          message:
            "A valid commerce provider environment is required.",
        },
        400,
      );
    }

    if (
      !supportsCommerceProviderConnectionEnvironment(
        provider,
        environment,
      )
    ) {
      return json(
        requestId,
        {
          ok:
            false,
          code:
            "COMMERCE_PROVIDER_CONNECTION_ENVIRONMENT_UNSUPPORTED",
          message:
            "This commerce provider connection adapter does not support the selected environment.",
        },
        409,
      );
    }

    const store =
      await prisma
        .commerceStore
        .findUnique({
          where: {
            buildProjectId,
          },
          select: {
            id:
              true,
          },
        });

    if (!store) {
      return json(
        requestId,
        {
          ok:
            false,
          code:
            "COMMERCE_STORE_NOT_FOUND",
          message:
            "Commerce store not found.",
        },
        404,
      );
    }

    if(adapter.paymentsCredentialField){
      const result=await configureStore(request,buildProjectId,store.id,environment,action,action==="connect"?body[adapter.paymentsCredentialField]:undefined);
      return json(requestId,await result.json().catch(()=>({ok:false,code:"PAYMENTS_UNAVAILABLE"})),result.status);
    }
    const secretStore =
      createBuildSecretStore({
        prisma,
      });

    const baseInput = {
      buildProjectId,
      storeId:
        store.id,
      environment,
      secretStore,
    } as const;

    const connection =
      action ===
        "connect"
        ? await adapter.connect(
            prisma,
            {
              ...baseInput,
              payload:
                body,
            },
          )
        : await adapter.disconnect(
            prisma,
            baseInput,
          );

    return json(
      requestId,
      {
        ok:
          true,
        connection,
      },
    );
  } catch (
    error
  ) {
    if (
      error instanceof
        CommerceProviderConnectionAdapterError
    ) {
      return json(
        requestId,
        {
          ok:
            false,
          code:
            error.code,
          message:
            error.message,
        },
        error.status,
      );
    }

    if (
      error instanceof
        BuildSecretStoreError
    ) {
      return json(
        requestId,
        {
          ok:
            false,
          code:
            "BUILD_SECRET_STORE_UNAVAILABLE",
          message:
            "Secure credential storage is unavailable.",
        },
        503,
      );
    }

    if (
      error instanceof
        BuildAccessError
    ) {
      return json(
        requestId,
        {
          ok:
            false,
          code:
            error.code,
          message:
            error.message,
        },
        error.code ===
          "BUILD_AUTH_REQUIRED"
          ? 401
          : 403,
      );
    }

    console.error(
      "[ZoeBuild commerce provider connection] failed",
      {
        requestId,
        buildProjectId,
        provider,
        action,
        error,
      },
    );

    return json(
      requestId,
      {
        ok:
          false,
        code:
          "COMMERCE_PROVIDER_CONNECTION_FAILED",
        message:
          "Commerce provider connection could not be completed.",
      },
      500,
    );
  }
}

export async function POST(
  request:
    Request,
  ctx:
    RouteContext,
) {
  return mutateConnection(
    "connect",
    request,
    ctx,
  );
}

export async function DELETE(
  request:
    Request,
  ctx:
    RouteContext,
) {
  return mutateConnection(
    "disconnect",
    request,
    ctx,
  );
}

/** Owner-only Shopify content discovery; never use the preview application grant for Admin reads. */
export async function GET(request:Request,ctx:RouteContext){
 const requestId=crypto.randomUUID();
 const {buildProjectId,provider}=await ctx.params;
 if(provider!=="shopify"||request.headers.get("sec-fetch-site")!=="same-origin")return json(requestId,{ok:false,code:"BUILD_FORBIDDEN"},403);
 try{
 const {requireShopifyOAuthOwnedStore}=await import("@/lib/commerce/shopifyOAuthRouteAccess");
 const {DISCOVERY_METHODS,validContentInput}=await import("@/lib/commerce/shopifyContentContract");
 const {discoverShopifyOwnerContent}=await import("@/lib/commerce/shopifyOwnerContent");
 const storeId=await requireShopifyOAuthOwnedStore(prisma,request,buildProjectId);
 const params=new URL(request.url).searchParams;
 if(params.get("method")==="operation.status"){
  const id=params.get("operationId")??"";
  if(params.size!==2||params.getAll("method").length!==1||params.getAll("operationId").length!==1||! /^[a-f0-9]{64}$/.test(id))return json(requestId,{ok:false,code:"SHOPIFY_CONTENT_INPUT_INVALID"},400);
  const actorUserId=(await loadCurrentBuildAccessSnapshot(request)).userId;if(!actorUserId)return json(requestId,{ok:false,code:"BUILD_AUTH_REQUIRED"},401);
  const budget=await rateLimit(`zoebuild-shopify-operation-status:${buildProjectId}:${actorUserId}`,{bucket:"zoebuild-shopify-operation-status",limit:120,window:"1 h"});if(!budget.ok)return json(requestId,{ok:false,code:"BUILD_RATE_LIMITED"},429);
  const {observeShopifyOwnerDiscovery}=await import("@/lib/commerce/shopifyOwnerContent");
  const {readShopifyMutationReceipt}=await import("@/lib/commerce/shopifyMutationJournal");
  const observe=()=>observeShopifyOwnerDiscovery(prisma,{buildProjectId,storeId,secretStore:createBuildSecretStore({prisma})});
  const observed=await observe();
  const result=await readShopifyMutationReceipt(prisma,{id,buildProjectId,storeId,actorUserId,binding:observed.binding});
  if(await requireShopifyOAuthOwnedStore(prisma,request,buildProjectId)!==storeId||(await loadCurrentBuildAccessSnapshot(request)).userId!==actorUserId||(await observe()).binding!==observed.binding)throw Error("SHOPIFY_OWNER_CONTENT_UNAVAILABLE");
  return result?json(requestId,{ok:true,result}):json(requestId,{ok:false,code:"SHOPIFY_OPERATION_NOT_FOUND"},404);
 }
 if([...params.keys()].some(k=>!["method","first","after","type","id","namespace","key"].includes(k)||params.getAll(k).length!==1))return json(requestId,{ok:false,code:"SHOPIFY_CONTENT_INPUT_INVALID"},400);
 const method=DISCOVERY_METHODS.find(m=>m===params.get("method"));const input={...(params.has("first")?{first:Number(params.get("first"))}:{}),...(params.has("after")?{after:params.get("after")}:{}),...(params.has("type")?{type:params.get("type")}: {}),...Object.fromEntries(["id","namespace","key"].filter(k=>params.has(k)).map(k=>[k,params.get(k)]))};
 if(!method||!validContentInput(method,input))return json(requestId,{ok:false,code:"SHOPIFY_CONTENT_INPUT_INVALID"},400);
 const limit=await rateLimit(`zoebuild-shopify-content:${buildProjectId}:${storeId}`,{bucket:"zoebuild-shopify-content",limit:120,window:"1 h"});if(!limit.ok)return json(requestId,{ok:false,code:"BUILD_RATE_LIMITED"},429);
 const result=await discoverShopifyOwnerContent(prisma,{buildProjectId,storeId,secretStore:createBuildSecretStore({prisma}),method,input,clientId:process.env.ZOEBUILD_SHOPIFY_CLIENT_ID,clientSecret:process.env.ZOEBUILD_SHOPIFY_CLIENT_SECRET});
 if(await requireShopifyOAuthOwnedStore(prisma,request,buildProjectId)!==storeId)throw new Error("SHOPIFY_OWNER_CONTENT_UNAVAILABLE");
 return json(requestId,{ok:true,result});
 }catch(e){const missing=e instanceof Error&&e.message==="SHOPIFY_CONTENT_SCOPE_REQUIRED";return json(requestId,{ok:false,code:missing?"SHOPIFY_CONTENT_SCOPE_REQUIRED":"SHOPIFY_OWNER_CONTENT_UNAVAILABLE"},missing?403:503);}
}

/** Merchant-approved content changes only. A test connection may target a real store. */
export async function PATCH(request:Request,ctx:RouteContext){
 let attemptedFileName:string|undefined;
 const requestId=crypto.randomUUID();const {buildProjectId,provider}=await ctx.params;
 if(provider!=="shopify"||request.headers.get("sec-fetch-site")!=="same-origin"||!process.env.APP_ORIGIN||request.headers.get("origin")!==process.env.APP_ORIGIN||!enforceSameOriginPost(request))return json(requestId,{ok:false,code:"BUILD_FORBIDDEN"},403);
 if(request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase()!=="application/json")return json(requestId,{ok:false,code:"SHOPIFY_CONTENT_INPUT_INVALID"},400);
 try{
 const {requireShopifyOAuthOwnedStore}=await import("@/lib/commerce/shopifyOAuthRouteAccess");
 const {readBoundedRequestBody}=await import("@/lib/commerce/readBoundedRequestBody");
 const {parseShopifyContentWrite}=await import("@/lib/commerce/shopifyContentWrites");
 const {executeShopifyOwnerMutation}=await import("@/lib/commerce/shopifyOwnerMutationExecution");

 const storeId=await requireShopifyOAuthOwnedStore(prisma,request,buildProjectId);
 const bytes=await readBoundedRequestBody(request,65536);if(!bytes)return json(requestId,{ok:false,code:"SHOPIFY_CONTENT_INPUT_INVALID"},413);
 let body:unknown;try{body=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes));}catch{return json(requestId,{ok:false,code:"SHOPIFY_CONTENT_INPUT_INVALID"},400);}
 const {parseShopifyFilePublish}=await import("@/lib/commerce/shopifyFilePublishContract");
 const file=parseShopifyFilePublish(body);
 if(file){
 const {requirePrivateMediaProject}=await import("@/lib/build/privateBuildMediaHttp");
 const {readOwnedShopifyPublishSource}=await import("@/lib/commerce/shopifyOwnedMediaSource");
 const {shopifyFilePublishName}=await import("@/lib/commerce/shopifyFilePublish");
 const {userId}=await requirePrivateMediaProject(request,buildProjectId);
 const budget=await rateLimit(`zoebuild-shopify-file:${buildProjectId}:${storeId}`,{bucket:"zoebuild-shopify-file",limit:20,window:"1 h"});if(!budget.ok)return json(requestId,{ok:false,code:"BUILD_RATE_LIMITED"},429);
 const ownedSource=await readOwnedShopifyPublishSource(request,buildProjectId,file.input.assetId,userId);
 if(!ownedSource)return json(requestId,{ok:false,code:"BUILD_MEDIA_NOT_FOUND"},404);
 const authorize=async()=>await requireShopifyOAuthOwnedStore(prisma,request,buildProjectId)===storeId&&(await requirePrivateMediaProject(request,buildProjectId)).userId===userId;
 const {source}=ownedSource;
 attemptedFileName=shopifyFilePublishName(source);
 const result=await executeShopifyOwnerMutation(prisma,{buildProjectId,storeId,actorUserId:userId,secretStore:createBuildSecretStore({prisma}),authorize,clientId:process.env.ZOEBUILD_SHOPIFY_CLIENT_ID,clientSecret:process.env.ZOEBUILD_SHOPIFY_CLIENT_SECRET},{write:file,source});
 return json(requestId,{ok:true,...result},202);
 }
 const write=parseShopifyContentWrite(body);if(!write)return json(requestId,{ok:false,code:"SHOPIFY_CONTENT_INPUT_INVALID"},400);
 const limit=await rateLimit(`zoebuild-shopify-content-write:${buildProjectId}:${storeId}`,{bucket:"zoebuild-shopify-content-write",limit:30,window:"1 h"});if(!limit.ok)return json(requestId,{ok:false,code:"BUILD_RATE_LIMITED"},429);
 const actorUserId=(await loadCurrentBuildAccessSnapshot(request)).userId;if(!actorUserId)return json(requestId,{ok:false,code:"BUILD_AUTH_REQUIRED"},401);
 const authorize=async()=>await requireShopifyOAuthOwnedStore(prisma,request,buildProjectId)===storeId&&(await loadCurrentBuildAccessSnapshot(request)).userId===actorUserId;
 const result=await executeShopifyOwnerMutation(prisma,{buildProjectId,storeId,actorUserId,secretStore:createBuildSecretStore({prisma}),authorize,clientId:process.env.ZOEBUILD_SHOPIFY_CLIENT_ID,clientSecret:process.env.ZOEBUILD_SHOPIFY_CLIENT_SECRET},{write});
 return json(requestId,{ok:true,...result});
 }catch(e){if(e instanceof ShopifyMutationJournalError)return json(requestId,{ok:false,code:e.code,operationId:e.operationId,...(attemptedFileName?{filename:attemptedFileName}:{})},e.code==="SHOPIFY_OPERATION_JOURNAL_UNAVAILABLE"?503:409);const code=e instanceof Error?e.message:"";if(["SHOPIFY_CONTENT_SCOPE_REQUIRED","SHOPIFY_CONTENT_TARGET_CHANGED","SHOPIFY_CONTENT_CONFLICT","SHOPIFY_CONTENT_PROVIDER_REJECTED","SHOPIFY_FILE_INPUT_INVALID","SHOPIFY_FILE_TRANSFER_FAILED","SHOPIFY_FILE_NAME_EXISTS"].includes(code))return json(requestId,{ok:false,code,...(attemptedFileName?{filename:attemptedFileName}:{})},code==="SHOPIFY_CONTENT_SCOPE_REQUIRED"?403:409);return json(requestId,{ok:false,code:"SHOPIFY_CONTENT_OUTCOME_UNKNOWN",...(attemptedFileName?{filename:attemptedFileName}:{})},503);}
}
