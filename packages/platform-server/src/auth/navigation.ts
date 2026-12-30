import { createHmac } from "node:crypto";

// A redirect completion marker suppresses only the next navigation round trip.
// It cannot authenticate a request. Product authority is still verified independently.
export function navigationMarker(service:"web"|"builder", path:string, session:string, key:string) {
  if (!key || !session || !path.startsWith("/")) throw Error("NAVIGATION_BINDING");
  return createHmac("sha256",key).update(JSON.stringify(["account-navigation-v1",service,path,session])).digest("hex");
}
export const navigationCookie="__Host-zoe-navigation";
export const navigationOptions={secure:true,httpOnly:true,sameSite:"lax",path:"/",maxAge:20} as const;
export function incomingDocument(req:Request) {
  return req.method==="GET" && req.headers.get("sec-fetch-dest")==="document" &&
    req.headers.get("sec-fetch-site")!=="same-origin" && !req.headers.has("authorization") &&
    !req.headers.has("next-router-prefetch") && req.headers.get("purpose")!=="prefetch";
}
