import {initializeFirstPreviewInventory,requireRetainedStorageCapacity} from "@zoeskoul/platform-server/billing/platformResourceLedger";
import "server-only";
import {sealGenerationGrant,GENERATION_GRANT_TTL,type GenerationGrant} from "./zoeDurableGenerationGrant";
import { INITIAL_GENERATION_KIND, initialGenerationIdentity, matchesInitialGenerationMeta } from "./initialBuildGenerationAuthority";
import { parseInitialBuildGeneration, type InitialBuildGeneration } from "./initialBuildGenerationContract";
import { createStarterProjectSpecification } from "./starterProjectSpecifications";

import {
  createBuildProjectCommand,
  parseProjectSpecification,
  type BuildAccessSnapshot,
  type BuildProjectPersistence,
  type InitialBuildProjectPersistenceInput,
} from "@zoeskoul/build-application";

import {
  CodeProjectScopeKind,
  CodeProjectVisibility,
  Prisma,
  type PrismaClient,
} from "@zoeskoul/db";

import { prisma } from "@zoeskoul/platform-server/prisma";
import { createZoeBuildUncommittedCodeProjectInTransaction } from "@zoeskoul/platform-server/projects/saveCodeProject";

import {
  COMMERCE_PROVIDER_ENVIRONMENTS,
  ZOESTORE_COMMERCE_PROVIDER,
  zoeStoreCommerceProviderRoutes,
} from "../commerce/nativeCommerceProvider";

function toPrismaJson(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
}

function buildSourceSettings(input: InitialBuildProjectPersistenceInput) {
  return {
    zoeBuild: {
      schemaVersion: 1,
      stackId: input.stackId,
      templateId: input.templateId,
      dependencyLock: input.dependencyLock,
      projectSpecification: input.specification,
    },
  };
}

function buildSourceMeta(input: InitialBuildProjectPersistenceInput) {
  return {
    product: "zoebuild",
    buildSpecificationVersion: input.specification.version,
    stackId: input.stackId,
    templateId: input.templateId,
  };
}

export class InitialBuildGenerationConflict extends Error {
  readonly code = "BUILD_INITIAL_GENERATION_CONFLICT";
  constructor() { super("Initial generation request conflicts with the retained project."); }
}
/**
 * Prisma is an infrastructure adapter for the provider-neutral Build
 * application service. Uncommitted CodeProject + BuildProject +
 * an optional provider-neutral CommerceStore are created in one transaction so
 * Build metadata can never point at a partially bootstrapped source project.
 */
function createPrismaBuildProjectPersistence(
  client: PrismaClient,
  initialRequest: InitialBuildGeneration,
  authorization?:Readonly<{sessionHash:string;funding:GenerationGrant["funding"]}>,
): BuildProjectPersistence {
  return {
    async createInitialBuildProject(input) {
      return client.$transaction(async (tx) => {
        const initial = initialRequest ? initialGenerationIdentity(input.ownerId, initialRequest) : null;
        if (initial && initialRequest) {
          // Serialize the owner-scoped creation key across concurrent HTTP attempts.
          // The existing CodeProject unique index is an additional durable boundary.
          await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${initial.runId}, 0))`;
          const prior = await tx.codeProject.findFirst({
            where: {ownerId: input.ownerId, creationRequestKey: initial.creationKey},
            select: {id: true, archivedAt: true, buildProject: {select: {id: true, status: true, stackId: true}}},
          });
          if (prior) {
            if (prior.archivedAt || !prior.buildProject || prior.buildProject.status === "archived" || prior.buildProject.stackId !== input.stackId) throw new InitialBuildGenerationConflict();
            const run = await tx.buildRun.findFirst({where: {id: initial.runId, buildProjectId: prior.buildProject.id,
              operation: "generate", provider: INITIAL_GENERATION_KIND}, select: {id: true,meta:true}});
            const message = await tx.zoeBuildChatMessage.findUnique({where: {buildProjectId_clientTurnId: {
              buildProjectId: prior.buildProject.id, clientTurnId: initialRequest.operationId}}, select: {role: true, text: true, savedVersion: true}});
            if (!run || !matchesInitialGenerationMeta(run.meta,initial.meta) || message?.role !== "user" || message.savedVersion !== 0 || message.text !== initialRequest.prompt) throw new InitialBuildGenerationConflict();
            // This is the original creation receipt, not authority for the current source.
            return {codeProjectId: prior.id, buildProjectId: prior.buildProject.id, sourceVersion: 0};
          }
        }
        const saved = await createZoeBuildUncommittedCodeProjectInTransaction(tx, {
          ownerId: input.ownerId,
          ...(initial ? {creationRequestKey: initial.creationKey} : {}),
          title: input.title,
          description: input.description,
          language: input.language,
          workspace: toPrismaJson(input.workspace),
          settings: toPrismaJson(buildSourceSettings(input)),
          meta: toPrismaJson(buildSourceMeta(input)),
          entryPath: input.entryPath,
          activePath: input.activePath,
          visibility: CodeProjectVisibility.private,
          scope: { kind: CodeProjectScopeKind.personal },
          createRevision: false,
          createdById: input.ownerId,
        });

        if (initial && !saved.changed) throw new InitialBuildGenerationConflict();
        if (saved.version !== 0) {
          throw new Error(
            `ZoeBuild bootstrap expected uncommitted CodeProject version 0, received ${saved.version}.`,
          );
        }

        await initializeFirstPreviewInventory(tx,input.ownerId);
        const buildProject = await tx.buildProject.create({
          data: {
            codeProjectId: saved.project.id,
            status: "draft",
            specVersion: input.specification.version,
            stackId: input.stackId,
            specification: toPrismaJson(input.specification),
          },
          select: { id: true },
        });

        await requireRetainedStorageCapacity(tx,input.ownerId);
        if (
          input.specification.requirements.commerce
        ) {
          const store =
            await tx.commerceStore.create({
              data: {
                buildProjectId: buildProject.id,
                status: "draft",
                name: input.title,
                defaultCurrency: "USD",
              },
              select: {
                id: true,
              },
            });

          for (
            const environment of
            COMMERCE_PROVIDER_ENVIRONMENTS
          ) {
            const connection =
              await tx
                .commerceProviderConnection
                .create({
                  data: {
                    storeId:
                      store.id,
                    provider:
                      ZOESTORE_COMMERCE_PROVIDER,
                    environment,
                    status:
                      "active",
                    config:
                      toPrismaJson({
                        kind:
                          "internal",
                      }),
                  },
                  select: {
                    id: true,
                  },
                });

            await tx
              .commerceProviderRoute
              .createMany({
                data:
                  zoeStoreCommerceProviderRoutes({
                    storeId:
                      store.id,
                    environment,
                    connectionId:
                      connection.id,
                  }),
              });
          }
        }

        if (initial && initialRequest) {
          // The user turn and undispatched launch are committed atomically with the project.
          // No AI call, credit reservation, database provisioning or job execution here.
          await tx.zoeBuildChatMessage.create({data: {buildProjectId: buildProject.id,
            savedVersion: 0, clientTurnId: initialRequest.operationId, role: "user", text: initialRequest.prompt}});
          const grant=authorization?sealGenerationGrant({rowId:initial.runId,userId:input.ownerId,projectId:buildProject.id,
            operationId:`zb:edit:${buildProject.id}:${initialRequest.operationId}`,sourceVersion:0},
            {sessionHash:authorization.sessionHash,funding:authorization.funding,expiresAt:Date.now()+GENERATION_GRANT_TTL,recoveries:0,route:"intent",
            body:{prompt:initialRequest.prompt,baseVersion:0,previousInstructions:[],conversation:[],autoContinue:true,autoApplyVerified:true,initialGeneration:true}}):null;
          await tx.buildRun.create({data: {id: initial.runId, buildProjectId: buildProject.id,
            operation: "generate", status: "queued", provider: INITIAL_GENERATION_KIND, meta: toPrismaJson({...initial.meta,...(grant?{continuationGrant:grant}:{})})}});
        }

        return {
          codeProjectId: saved.project.id,
          buildProjectId: buildProject.id,
          sourceVersion: saved.version,
        };
      }, initialRequest ? {isolationLevel: "ReadCommitted"} : undefined);
    },
  };
}

/** Server-only foundation. An authenticated route must separately authorize and
 * dispatch the queued launch through the existing metered intent/edit engine.
 * Do not use this creation receipt as current revision or billing authority. */
export async function createInitialBuildGeneration(args: {
  access: BuildAccessSnapshot; request: unknown; createdAt?: number; client?: PrismaClient;
  sessionHash?:string;
}) {
  const request = parseInitialBuildGeneration(args.request);
  if (!request) throw new Error("BUILD_INITIAL_GENERATION_INVALID");
  const created = await createBuildProjectCommand({access: args.access,
    specification: parseProjectSpecification(createStarterProjectSpecification("New project")),
    createdAt: args.createdAt ?? Date.now(),
    persistence: createPrismaBuildProjectPersistence(args.client ?? prisma, request,args.sessionHash?{sessionHash:args.sessionHash,funding:args.access.entitlements.length===0?"free_generation":"paid"}:undefined)});
  return {codeProjectId: created.codeProjectId, buildProjectId: created.buildProjectId,
    initialSourceVersion: created.sourceVersion, operationId: request.operationId};
}
