import "server-only";
import { randomUUID } from "node:crypto";
import type { Prisma, PrismaClient } from "@zoeskoul/db";
import { readBuildSecretMasterKeyFromEnvironment } from "@zoeskoul/platform-server/security/buildSecretStore";
import { containsConnectorCapabilities, normalizedConnectorCapabilities, openConnectorCredential, sealConnectorCredential, validInstallationIdentity, type InstallationIdentity } from "./connectorInstallationEnvelope";

// Internal server-side authority only. No browser or model may supply a verified
// external identity or credentials. Provider adapters must establish both.
type Environment = InstallationIdentity["environment"];
export type ConnectorProjectScope = Readonly<{ ownerId: string; buildProjectId: string; connectorId: string; applicationId: string; environment: Environment }>;
type Scope = ConnectorProjectScope;
export type ConnectorBindingProjection = (tx: Prisma.TransactionClient, binding: Readonly<{id:string;installationId:string;externalResourceId:string}>) => Promise<void>;
type OperationKind = "authorizing" | "rotating";
export type ConnectorInstallationOperation = Readonly<{ identity: InstallationIdentity; operationId: string; revision: number; kind: OperationKind }>;
type Operation = ConnectorInstallationOperation;
const denied = (): never => { throw new Error("CONNECTOR_AUTHORITY_UNAVAILABLE"); };
const deadline = () => new Date(Date.now() + 120_000);
const view = {id: true, connectorId: true, environment: true, accountLabel: true, capabilities: true} as const;
const identityOf = (row: InstallationIdentity): InstallationIdentity => ({id: row.id, ownerId: row.ownerId, connectorId: row.connectorId, applicationId: row.applicationId, externalResourceId: row.externalResourceId, environment: row.environment});
const scopeWhere = (scope: Scope) => ({buildProjectId: scope.buildProjectId, ownerId: scope.ownerId, connectorId: scope.connectorId, environment: scope.environment});
async function requireProject(tx: Prisma.TransactionClient, scope: Scope) {
  const rows = await tx.$queryRaw<Array<{id: string}>>`SELECT b.id FROM "BuildProject" b JOIN "CodeProject" c ON c.id=b."codeProjectId" WHERE b.id=${scope.buildProjectId} AND c."ownerId"=${scope.ownerId} AND c."archivedAt" IS NULL AND b.status<>'archived' FOR UPDATE OF b FOR SHARE OF c`;
  if (rows.length !== 1) denied();
}
/** List public metadata only, filtered by authenticated owner and requested capability. */
export async function listReusableConnectorInstallations(client: PrismaClient, scope: Scope, required: readonly string[]) {
  const capabilities = normalizedConnectorCapabilities(required);
  return client.$transaction(async tx => {
    await requireProject(tx, scope);
    return tx.connectorInstallation.findMany({where: {ownerId: scope.ownerId, connectorId: scope.connectorId, applicationId: scope.applicationId, environment: scope.environment, status: "active", capabilities: {hasEvery: capabilities}}, select: view, orderBy: {id: "asc"}});
  }, {isolationLevel: "Serializable"});
}
/** An explicit owner selection; never replace an existing different binding implicitly. */
export async function bindConnectorInstallation(client: PrismaClient, scope: Scope, installationId: string, required: readonly string[], project?: ConnectorBindingProjection) {
  const capabilities = normalizedConnectorCapabilities(required);
  return client.$transaction(async tx => {
    await requireProject(tx, scope);
    const installation = await tx.connectorInstallation.findFirst({where: {id: installationId, ownerId: scope.ownerId, connectorId: scope.connectorId, applicationId: scope.applicationId, environment: scope.environment, status: "active", capabilities: {hasEvery: capabilities}}, select: {id:true,externalResourceId:true}});
    if (!installation) return denied();
    const slot = await tx.connectorProjectBinding.findUnique({where: {buildProjectId_connectorId_environment: {buildProjectId: scope.buildProjectId, connectorId: scope.connectorId, environment: scope.environment}}});
    if (slot && (slot.ownerId !== scope.ownerId || slot.installationId !== installation.id)) return denied();
    const binding = slot ? await tx.connectorProjectBinding.update({where: {id: slot.id}, data: {capabilities}, select: {id: true}}) : await tx.connectorProjectBinding.create({data: {...scopeWhere(scope), installationId: installation.id, capabilities}, select: {id: true}});
    if (project) await project(tx,{id:binding.id,installationId:installation.id,externalResourceId:installation.externalResourceId});
    return binding;
  }, {isolationLevel: "Serializable"});
}
/** Project unlink never rotates, deletes or remotely revokes the shared installation. */
export async function unbindConnectorInstallation(client: PrismaClient, scope: Scope) {
  return client.$transaction(async tx => {await requireProject(tx, scope); return tx.connectorProjectBinding.deleteMany({where: {...scopeWhere(scope), installation: {applicationId: scope.applicationId}}});}, {isolationLevel: "Serializable"});
}
/** Resolve private credentials only through an active owner/project/capability binding. */
export async function resolveBoundConnectorCredential(client: PrismaClient, scope: Scope, required: readonly string[]) {
  const capabilities = normalizedConnectorCapabilities(required);
  return client.$transaction(async tx => {
    await requireProject(tx, scope);
    const binding = await tx.connectorProjectBinding.findFirst({where: {...scopeWhere(scope), capabilities: {hasEvery: capabilities}, installation: {status: "active", ownerId: scope.ownerId, connectorId: scope.connectorId, applicationId: scope.applicationId, environment: scope.environment, capabilities: {hasEvery: capabilities}}}, include: {installation: true}});
    if (!binding || !binding.installation.credentialEnvelope) return denied();
    const i = binding.installation;
    return {bindingId:binding.id, bindingCapabilities:binding.capabilities, installationId: i.id, identity: identityOf(i), revision: i.credentialRevision, credential: openConnectorCredential(readBuildSecretMasterKeyFromEnvironment(), identityOf(i), i.credentialRevision, i.credentialEnvelope)};
  }, {isolationLevel: "Serializable"});
}
/** Reserve globally unique identity BEFORE exchanging an authorization code.
 * Signed provider callback and authenticated consent are adapter responsibilities.
 * A conflicting owner or outstanding operation is never silently taken over.
 */
export async function reserveConnectorInstallation(client: PrismaClient, input: Omit<InstallationIdentity, "id"> & {accountLabel: string}): Promise<Operation> {
  const identity = identityOf({...input, id: randomUUID()});
  if (!validInstallationIdentity(identity) || typeof input.accountLabel !== "string" || !input.accountLabel.trim() || input.accountLabel.length > 253 || /[\x00-\x1f\x7f]/.test(input.accountLabel)) return denied();
  const operationId = randomUUID();
  const row = await client.connectorInstallation.create({data: {...identity, accountLabel: input.accountLabel, status: "authorizing", operationId, operationExpiresAt: deadline()}});
  return {identity: identityOf(row), operationId, revision: 0, kind: "authorizing"};
}
/** Begin one operation per installation. Reauthorization must follow explicit consent;
 * rotation returns the current credential only to the internal adapter.
 * Expired/ambiguous remote operations are NOT stolen or retried automatically.
 */
export async function claimConnectorInstallationOperation(client: PrismaClient, ownerId: string, installationId: string, kind: OperationKind): Promise<{operation: Operation; credential: Record<string, unknown> | null}> {
  if (kind !== "authorizing" && kind !== "rotating") return denied();
  return client.$transaction(async tx => {
    const row = await tx.connectorInstallation.findFirst({where: {id: installationId, ownerId, operationId: null, status: {in: kind === "rotating" ? ["active"] : ["active", "reauthorization-required", "revoked"]}}});
    if (!row || row.credentialRevision >= 2147483647) return denied();
    const identity = identityOf(row);
    const credential = kind === "rotating" ? openConnectorCredential(readBuildSecretMasterKeyFromEnvironment(), identity, row.credentialRevision, row.credentialEnvelope) : null;
    const operationId = randomUUID();
    const changed = await tx.connectorInstallation.updateMany({where: {id: row.id, ownerId, status: row.status, operationId: null, credentialRevision: row.credentialRevision}, data: {status: kind, operationId, operationExpiresAt: deadline()}});
    if (changed.count !== 1) return denied();
    return {operation: {identity, operationId, revision: row.credentialRevision, kind}, credential};
  }, {isolationLevel: "Serializable"});
}
function operationWhere(operation: Operation) {
  return {...operation.identity, operationId: operation.operationId, status: operation.kind, credentialRevision: operation.revision};
}
/** Only the same live operation can publish the next credential revision. */
export async function completeConnectorInstallationOperation(client: PrismaClient, operation: Operation, credential: Record<string, unknown>, granted: readonly string[]) {
  const capabilities = normalizedConnectorCapabilities(granted);
  const credentialEnvelope = sealConnectorCredential(readBuildSecretMasterKeyFromEnvironment(), operation.identity, operation.revision + 1, credential);
  const changed = await client.connectorInstallation.updateMany({where: {...operationWhere(operation), operationExpiresAt: {gt: new Date()}}, data: {status: "active", credentialEnvelope, credentialRevision: {increment: 1}, capabilities, operationId: null, operationExpiresAt: null}});
  if (changed.count !== 1) denied();
}
/** Fail closed after a possible remote mutation; never restore potentially consumed tokens. */
export async function failConnectorInstallationOperation(client: PrismaClient, operation: Operation) {
  const changed = await client.connectorInstallation.updateMany({where: operationWhere(operation), data: {status: "reauthorization-required", operationId: null, operationExpiresAt: null}});
  if (changed.count !== 1) denied();
}
/** Provider caller may narrow grants, but must not issue a credential for an unbound capability. */
export const connectorBindingAllows = containsConnectorCapabilities;

/** Called only after the provider callback has been verified and consumed.
 * The project slot, owner, application and resource are checked before any
 * remote token exchange. A conflicting existing binding is not replaced.
 * A concurrent create or claim fails closed (unique index / serializable CAS).
 */
export async function beginBoundConnectorAuthorization(client: PrismaClient, scope: Scope, externalResourceId: string, accountLabel: string): Promise<{operation: Operation; previous: Record<string, unknown> | null; previousActive: boolean}> {
  const identity: InstallationIdentity = {id: randomUUID(), ownerId: scope.ownerId, connectorId: scope.connectorId, applicationId: scope.applicationId, externalResourceId, environment: scope.environment};
  if (!validInstallationIdentity(identity) || !accountLabel.trim() || accountLabel.length > 253 || /[\x00-\x1f\x7f]/.test(accountLabel)) return denied();
  return client.$transaction(async tx => {
    await requireProject(tx, scope);
    const existing = await tx.connectorInstallation.findFirst({where: {connectorId: scope.connectorId, applicationId: scope.applicationId, externalResourceId}});
    const slot = await tx.connectorProjectBinding.findUnique({where: {buildProjectId_connectorId_environment: {buildProjectId: scope.buildProjectId, connectorId: scope.connectorId, environment: scope.environment}}});
    if (slot && (!existing || slot.installationId !== existing.id || slot.ownerId !== scope.ownerId)) return denied();
    const operationId = randomUUID();
    if (!existing) {
      await tx.connectorInstallation.create({data: {...identity, accountLabel, status: "authorizing", operationId, operationExpiresAt: deadline()}});
      return {operation: {identity, operationId, revision: 0, kind: "authorizing"}, previous: null, previousActive: false};
    }
    if (existing.ownerId !== scope.ownerId || existing.environment !== scope.environment || existing.operationId !== null || !["active", "reauthorization-required", "revoked"].includes(existing.status) || existing.credentialRevision >= 2147483647) return denied();
    const currentIdentity = identityOf(existing);
    const previous = existing.credentialEnvelope ? openConnectorCredential(readBuildSecretMasterKeyFromEnvironment(), currentIdentity, existing.credentialRevision, existing.credentialEnvelope) : null;
    const changed = await tx.connectorInstallation.updateMany({where: {id: existing.id, ownerId: scope.ownerId, status: existing.status, credentialRevision: existing.credentialRevision, operationId: null}, data: {status: "authorizing", operationId, operationExpiresAt: deadline()}});
    if (changed.count !== 1) return denied();
    return {operation: {identity: currentIdentity, operationId, revision: existing.credentialRevision, kind: "authorizing"}, previous, previousActive: existing.status === "active"};
  }, {isolationLevel: "Serializable"});
}

/** A refresh is authorized by an existing active binding, not by an ID supplied
 * by a client. Its revision and binding are fenced in the same transaction. */
export async function claimBoundConnectorRotation(client: PrismaClient, scope: Scope, required: readonly string[], expectedRevision: number, installationId: string): Promise<{operation: Operation; credential: Record<string, unknown>}> {
  const capabilities = normalizedConnectorCapabilities(required);
  return client.$transaction(async tx => {
    await requireProject(tx, scope);
    const binding = await tx.connectorProjectBinding.findFirst({where: {...scopeWhere(scope), installationId, capabilities: {hasEvery: capabilities}, installation: {status: "active", ownerId: scope.ownerId, connectorId: scope.connectorId, applicationId: scope.applicationId, environment: scope.environment, credentialRevision: expectedRevision, capabilities: {hasEvery: capabilities}}}, include: {installation: true}});
    if (!binding || !binding.installation.credentialEnvelope) return denied();
    const row = binding.installation;
    if (row.operationId !== null || row.credentialRevision >= 2147483647) return denied();
    const identity = identityOf(row);
    const credential = openConnectorCredential(readBuildSecretMasterKeyFromEnvironment(), identity, row.credentialRevision, row.credentialEnvelope);
    const operationId = randomUUID();
    const changed = await tx.connectorInstallation.updateMany({where: {id: row.id, ownerId: scope.ownerId, status: "active", operationId: null, credentialRevision: row.credentialRevision}, data: {status: "rotating", operationId, operationExpiresAt: deadline()}});
    if (changed.count !== 1) return denied();
    return {operation: {identity, operationId, revision: row.credentialRevision, kind: "rotating"}, credential};
  }, {isolationLevel: "Serializable"});
}

/** Publish the verified credential and the initiating project's grant together.
 * If the project was deleted/rebound during remote work, publish nothing. */
export async function completeBoundConnectorAuthorization(client: PrismaClient, scope: Scope, operation: Operation, credential: Record<string, unknown>, granted: readonly string[], required: readonly string[], project?: ConnectorBindingProjection) {
  const capabilities = normalizedConnectorCapabilities(granted), requested = normalizedConnectorCapabilities(required);
  if (operation.kind !== "authorizing" || operation.identity.ownerId !== scope.ownerId || operation.identity.connectorId !== scope.connectorId || operation.identity.applicationId !== scope.applicationId || operation.identity.environment !== scope.environment || !containsConnectorCapabilities(capabilities, requested)) return denied();
  const credentialEnvelope = sealConnectorCredential(readBuildSecretMasterKeyFromEnvironment(), operation.identity, operation.revision + 1, credential);
  return client.$transaction(async tx => {
    await requireProject(tx, scope);
    const slot = await tx.connectorProjectBinding.findUnique({where: {buildProjectId_connectorId_environment: {buildProjectId: scope.buildProjectId, connectorId: scope.connectorId, environment: scope.environment}}});
    if (slot && (slot.installationId !== operation.identity.id || slot.ownerId !== scope.ownerId)) return denied();
    const changed = await tx.connectorInstallation.updateMany({where: {...operationWhere(operation), operationExpiresAt: {gt: new Date()}}, data: {status: "active", credentialEnvelope, credentialRevision: {increment: 1}, capabilities, operationId: null, operationExpiresAt: null}});
    if (changed.count !== 1) return denied();
    const binding = slot ? await tx.connectorProjectBinding.update({where: {id: slot.id}, data: {capabilities: requested}, select: {id: true}}) : await tx.connectorProjectBinding.create({data: {...scopeWhere(scope), installationId: operation.identity.id, capabilities: requested}, select: {id: true}});
    if (project) await project(tx,{id:binding.id,installationId:operation.identity.id,externalResourceId:operation.identity.externalResourceId});
    return binding;
  }, {isolationLevel: "Serializable"});
}
