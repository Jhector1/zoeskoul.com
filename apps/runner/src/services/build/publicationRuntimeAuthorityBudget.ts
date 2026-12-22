// Fixed trusted Runner policy for a publication-bound verification runtime.
// The HTTP deadline must expire before the enclosing relay/attach deadline,
// and a fresh authorization must finish before any upstream TLS handshake.
export const PUBLICATION_RUNTIME_AUTHORITY_HTTP_MS=8_000;
export const PUBLICATION_RUNTIME_AUTHORITY_CHECK_MS=8_500;
export const PUBLICATION_RUNTIME_AUTHORITY_HANDSHAKE_MS=12_000;

// The fixed SQL identity probe opens a fresh connection through the relay.
// Its driver and enclosing worker deadlines must accommodate the full
// authorized handshake, not the shorter interactive-preview deadline.
export const DATABASE_PROBE_CONNECT_MS=2_500;
export const DATABASE_PROBE_QUERY_MS=2_500;
export const DATABASE_PROBE_WORKER_MS=7_000;
export const PUBLICATION_DATABASE_PROBE_CONNECT_MS=PUBLICATION_RUNTIME_AUTHORITY_HANDSHAKE_MS+1_000;
export const PUBLICATION_DATABASE_PROBE_WORKER_MS=PUBLICATION_DATABASE_PROBE_CONNECT_MS+DATABASE_PROBE_QUERY_MS+2_000;

/** Only an actual aborted deadline is retriable; a denial is never one. */
export class PublicationRuntimeAuthorityTimeout extends Error {
 constructor(){super("APP_DATABASE_PUBLICATION_AUTHORITY_TIMEOUT");this.name="PublicationRuntimeAuthorityTimeout";}
}
