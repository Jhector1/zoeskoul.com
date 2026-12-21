// Fixed trusted Runner policy for a publication-bound verification runtime.
// The HTTP deadline must expire before the enclosing relay/attach deadline,
// and a fresh authorization must finish before any upstream TLS handshake.
export const PUBLICATION_RUNTIME_AUTHORITY_HTTP_MS=8_000;
export const PUBLICATION_RUNTIME_AUTHORITY_CHECK_MS=8_500;
export const PUBLICATION_RUNTIME_AUTHORITY_HANDSHAKE_MS=12_000;

/** Only an actual aborted deadline is retriable; a denial is never one. */
export class PublicationRuntimeAuthorityTimeout extends Error {
 constructor(){super("APP_DATABASE_PUBLICATION_AUTHORITY_TIMEOUT");this.name="PublicationRuntimeAuthorityTimeout";}
}
