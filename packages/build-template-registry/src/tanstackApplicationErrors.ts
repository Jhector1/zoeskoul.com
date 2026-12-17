/** Source shipped with new TanStack apps. Keep all diagnostics server-side. */
export const TANSTACK_APPLICATION_ERRORS_SOURCE = `import { randomUUID } from "node:crypto";

const messages = {
  invalid_input: "Check the information you entered and try again.",
  invalid_credentials: "The email or password is incorrect.",
  conflict: "That operation conflicts with a recent change. Refresh and try again.",
  unavailable: "This operation is temporarily unavailable. Try again shortly.",
} as const;

export class PublicApplicationError extends Error {
  constructor(readonly code: keyof typeof messages) {
    super(messages[code]);
  }
}

/** Wrap server functions around application operations. Use explicit public
 * errors for expected validation and auth failures, never rethrow provider text. */
export async function withPublicApplicationError<T>(operation: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof PublicApplicationError) throw new PublicApplicationError(error.code);
    const id = randomUUID();
    const code = error && typeof error === "object" && "code" in error ? error.code : null;
    console.error("Application server operation failed", {
      id, operation: /^[a-z][a-zA-Z0-9_]{0,63}$/.test(operation) ? operation : "unknown",
      databaseCode: typeof code === "string" && /^(?:P[0-9]{4}|[0-9A-Z]{5})$/.test(code) ? code : null,
    });
    throw new PublicApplicationError("unavailable");
  }
}
`;
