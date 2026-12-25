// Fixed trusted Runner policy for a publication-bound verification runtime.
// The HTTP deadline must expire before the enclosing relay/attach deadline,
// and a fresh authorization must finish before any upstream TLS handshake.
import {ZOEBUILD_TIMING} from "@zoeskoul/build-executor-contracts";
const timing=ZOEBUILD_TIMING.databaseProbe;
export const PUBLICATION_RUNTIME_AUTHORITY_HTTP_MS=timing.publicationAuthorityHttpMs;
export const PUBLICATION_RUNTIME_AUTHORITY_CHECK_MS=timing.publicationAuthorityCheckMs;
export const PUBLICATION_RUNTIME_AUTHORITY_HANDSHAKE_MS=timing.publicationAuthorityHandshakeMs;

// The fixed SQL identity probe opens a fresh connection through the relay.
// Its driver and enclosing worker deadlines must accommodate the full
// authorized handshake, not the shorter interactive-preview deadline.
export const DATABASE_PROBE_CONNECT_MS=timing.connectMs;
export const DATABASE_PROBE_QUERY_MS=timing.queryMs;
export const DATABASE_PROBE_WORKER_MS=timing.workerMs;
export const PUBLICATION_DATABASE_PROBE_CONNECT_MS=timing.publicationConnectMs;
export const PUBLICATION_DATABASE_PROBE_WORKER_MS=timing.publicationWorkerMs;

/** Only an actual aborted deadline is retriable; a denial is never one. */
export class PublicationRuntimeAuthorityTimeout extends Error {
 constructor(){super("APP_DATABASE_PUBLICATION_AUTHORITY_TIMEOUT");this.name="PublicationRuntimeAuthorityTimeout";}
}
