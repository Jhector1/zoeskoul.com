// Only the isolated compiled Payments process loads this transport. Use the
// real Stripe SDK and intercept its HTTP boundary, refusing unknown requests.
const https = require("node:https");

const {syncBuiltinESMExports}=require("node:module");
if (process.env.PAYMENT_TEST_DATABASE!=="isolated22" || process.env.LEARNOIR_STRIPE_SECRET_KEY!=="sk_live_platform_simulator_only" ||
  new URL(process.env.DATABASE_URL).host!=="zoeskoul-postgres17:5432" || process.env.PAYMENT_RUNTIME!=="canonical") throw Error("FIXTURE_ONLY");
const request=https.request;
https.request=function(options,...rest){
  if(options.host!=="api.stripe.com")return request.call(this,options,...rest);
  if(options.method!=="GET")throw Error("UNEXPECTED_PROVIDER_MUTATION");
  return request.call(this,{host:"127.0.0.1",port:19723,path:options.path,method:"GET"},...rest);
};
syncBuiltinESMExports();
