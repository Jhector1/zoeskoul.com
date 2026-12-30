import { publicSelector } from "../../../runtime";
import { scope, headers } from "../../../session";
import { withdraw } from "../../../campaign";
export function GET() {
  return new Response(
    '<!doctype html><title>Mail preferences</title><form method="post"><button>Unsubscribe from marketing</button></form>',
    { headers: { ...headers, "Content-Type": "text/html; charset=utf-8" } },
  );
}
export async function POST(req: Request) {
  try {
    const q = new URL(req.url).searchParams;
    const route=publicSelector();
    if(q.size!==(route?3:2) || (route && q.get("route")!==route) || !q.has("id") || !q.has("sig")) throw Error();
    await withdraw(scope(), q.get("id") ?? "", q.get("sig") ?? "");
    return new Response("Marketing emails stopped. Messages already submitted may still arrive.", {
      headers,
    });
  } catch {
    return new Response("Unable to verify this request.", { status: 400, headers });
  }
}
