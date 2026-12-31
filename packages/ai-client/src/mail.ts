/** Mail calls the private project authority which verifies the Accounts proof,
 * owns entitlement and reservation, and dispatches through the ZoeAI client. */
export async function mailDraft(gateway:{origin:string;secret:string},path:string,projectId:string,body:string,signal:AbortSignal,workspaceId:string){
  return fetch(gateway.origin+path,{
    method:"POST",redirect:"error",signal,
    headers:{"x-zoemail-workspace":workspaceId,"x-zoemail-ai":gateway.secret,"x-zoemail-project":projectId,"Content-Type":"application/json"},body,
  });
}
