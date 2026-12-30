export function workspaceReply(response:Response):Response {
  const headers=new Headers({"Cache-Control":"private, no-store","Referrer-Policy":"no-referrer","X-Content-Type-Options":"nosniff"});
  const content=response.headers.get("content-type")?.split(";")[0];
  if(content!=="application/json"&&content!=="application/octet-stream")return workspaceUnavailable(response.status===401?401:response.status===403?403:503);
  if(response.status===204||response.status===205||(response.status>=300&&response.status<400))return workspaceUnavailable();
  headers.set("content-type",content);
  if(content==="application/octet-stream"){
    const disposition=response.headers.get("content-disposition");
    if(!response.ok||!disposition||!/^attachment; filename="[^"\r\n]+"$/.test(disposition))return workspaceUnavailable();
    headers.set("content-disposition",disposition);
    headers.set("content-security-policy","sandbox; default-src 'none'");
  }
  return new Response(response.body,{status:response.status,headers});
}
export function workspaceUnavailable(status=503){
  return Response.json({error:status===401?"MAIL_SESSION_EXPIRED":status===403?"MAIL_DENIED":"MAIL_DISABLED"},{status,headers:{"Cache-Control":"private, no-store"}});
}
