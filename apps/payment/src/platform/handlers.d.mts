export const routes: Record<string, (request: Request) => Promise<Response>>;
export function session(hash: string): Promise<{ authenticated: boolean; user: { id: string } | null }>;
