/** The private Runner authority is exclusively served by the standalone backend.
 * Browser-facing Next.js never evaluates a service credential or private request. */
export const runtime="nodejs";
export const dynamic="force-dynamic";
export async function POST(){return Response.json({ok:false},{status:403,headers:{"Cache-Control":"no-store, max-age=0","X-Content-Type-Options":"nosniff"}});}
