// Process-only probe for the private supervisor before activation. The database,
// browser exchange store and service capabilities are checked separately.
export const dynamic = "force-dynamic";
export function GET(){
  return new Response(null,{status:204,headers:{"Cache-Control":"no-store"}});
}
