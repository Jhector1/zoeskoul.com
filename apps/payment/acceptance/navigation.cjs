// Restrict the compiled Builder's service requests to the isolated Web listener.
if(process.env.PAYMENT_TEST_DATABASE!=="isolated22" ||
 new URL(process.env.DATABASE_URL).host!=="127.0.0.2:5432")throw Error("LOCAL_ONLY");
const send=global.fetch;
global.fetch=(url,init)=>{
 const target=new URL(url instanceof Request?url.url:url);
 if(target.origin==="https://zoeskoul.com" && /^\/api\/auth\/build-handoff\/(exchange|session|renew|revoke)$/.test(target.pathname)){
   return send("http://127.0.0.1:3000"+target.pathname,init);
 }
 return send(url,init);
};
