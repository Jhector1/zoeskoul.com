/** Type-only declaration for Next.js's server-only marker in the shared package.
 * Next.js enforces the runtime client boundary; the standalone generation worker
 * resolves the marker through its existing server module loader.
 */
declare module "server-only";
