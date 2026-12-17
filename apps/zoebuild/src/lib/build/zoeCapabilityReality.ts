import "server-only";
import {observeOwnedDevelopmentDatabase} from "@zoeskoul/platform-server/projects/standaloneDatabaseCoordinator";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {COMMERCE_PROVIDER_DEFINITIONS} from "@/lib/commerce/commerceProviderCatalog";
import {supportsCommerceProviderExecutionForEnvironments} from "@/lib/commerce/commerceRuntimeRegistry";
import {COMMERCE_PROVIDER_CAPABILITIES} from "@/lib/commerce/nativeCommerceProvider";
import {productionHostedUiAllowed} from "./hostedProductionPolicy";
import {buildZoeCapabilityEvidence} from "./zoeCapabilityEvidence";

/** Owner authorization MUST occur in the calling route before this function.
 * Projects only connection status and a Storefront-credential presence boolean.
 * Vault references are never included in model evidence or read from the vault.
 * A failed read is reported as unknown, not a disconnected account.
 */
export async function resolveZoeCapabilityReality(input: Readonly<{
  ownerId: string;
  buildProjectId: string;
  project: Readonly<{stackId: string|null; status: string; sourceVersion: number}>;
  aiEditAllowed: boolean;
}>) {
  let commerceLookup: "loaded" | "failed" = "loaded";
  let store: Awaited<ReturnType<typeof readCommerceStatus>> = null;
  try {
    store = await readCommerceStatus(input.buildProjectId);
  } catch (error) {
    commerceLookup = "failed";
    console.warn("[ZoeBuild capability reality] commerce connection status unavailable", {
      errorName: error instanceof Error ? error.name : "UnknownError",
    });
  }
  const runtimeProviders = COMMERCE_PROVIDER_DEFINITIONS.map(provider => ({
    id: provider.id, connectionRequired: provider.connectionRequired,
    executableCapabilities: COMMERCE_PROVIDER_CAPABILITIES.filter(capability =>
      supportsCommerceProviderExecutionForEnvironments(
        provider.id, capability, provider.environments)),
  }));
  // Use the same canonical hosting policy as the editor, not the retired
  // static origin. Configuration is not a plan entitlement or live health proof.
  const publishConfigured = productionHostedUiAllowed(input.buildProjectId,input.ownerId,input.project.stackId,process.env);
  return buildZoeCapabilityEvidence({
    project: input.project, aiEditAllowed: input.aiEditAllowed,
    publishEnabled: publishConfigured,
    commerceLookup, commerceStorePresent: Boolean(store),
    connections: (store?.providerConnections ?? []).map(({provider,environment,status,storefrontSecretRef})=>({
      provider,environment,status,storefrontConfigured:provider==="shopify"&&status==="active"&&Boolean(storefrontSecretRef),
    })),
    routes: (store?.providerRoutes ?? []).map(route => ({
      provider: route.provider, environment: route.environment,
      capability: route.capability, connected: route.connection?.status === "active",
    })),
    runtimeProviders,
    developmentDatabase: await observeOwnedDevelopmentDatabase(prisma,{ownerId:input.ownerId,projectId:input.buildProjectId,sourceVersion:input.project.sourceVersion}),
  });
}

function readCommerceStatus(buildProjectId: string) {
  return prisma.commerceStore.findUnique({
    where: {buildProjectId},
    select: {
      providerConnections: {select: {provider: true, environment: true, status: true, storefrontSecretRef:true}},
      providerRoutes: {select: {provider: true, environment: true, capability: true,
        connection: {select: {status: true}}}},
    },
  });
}
