import https from "node:https";
import http from "node:http";
import fs from "node:fs";
const read = (file) => fs.readFileSync("/private/tmp/zoe22c/lab/" + file);
https
  .createServer({ key: read("server.key"), cert: read("server.crt") }, (req, res) => {
    const proxy = http.request(
      { host: "127.0.0.1", port: 19721, path: req.url, method: req.method, headers: req.headers },
      (upstream) => {
        res.writeHead(upstream.statusCode, upstream.headers);
        upstream.pipe(res);
      },
    );
    proxy.on("error", () => res.writeHead(503).end());
    req.pipe(proxy);
  })
  .listen(19722, "127.0.0.1");

const prices=process.env.ZOEBUILD_AI_STRIPE_PRICE_IDS.split(",");
const product={id:"prod_fixture",livemode:true,active:true};
const common={object:"price",livemode:true,active:true,currency:"usd",billing_scheme:"per_unit",nickname:null,custom_unit_amount:null};
const pack={...common,id:process.env.V22_PACK,product,unit_amount:500,type:"one_time",recurring:null};
https.createServer({key:read("server.key"),cert:read("server.crt")},(req,res)=>{
  const path=new URL(req.url,"http://fixture.invalid").pathname;
  const reply=value=>{res.setHeader("content-type","application/json");res.end(JSON.stringify(value));};
  if(req.method!=="GET")return res.writeHead(405).end();
  if(path==="/v1/charges/ch_historical22c")return reply({id:"ch_historical22c",object:"charge",
    payment_intent:"pi_historical22c",livemode:true,paid:true,captured:true,disputed:false,currency:"usd",
    amount:1500,amount_refunded:1500});
  if(path==="/v1/refunds" && new URL(req.url,"https://fixture.invalid").searchParams.get("charge")==="ch_historical22c")
    return reply({object:"list",has_more:false,data:[{id:"re_historical22c",object:"refund",amount:1500,currency:"usd",status:"succeeded",charge:"ch_historical22c"}]});
  if(path==="/v1/prices")return reply({object:"list",has_more:false,data:[pack]});
  if(path==="/v1/prices/"+pack.id)return reply(pack);
  if(path==="/v1/billing_portal/configurations/bpc_fixture")return reply({id:"bpc_fixture",object:"billing_portal.configuration",livemode:true,active:true,
    features:{subscription_update:{enabled:false},subscription_cancel:{enabled:true,mode:"at_period_end",proration_behavior:"none"},
      payment_method_update:{enabled:true},invoice_history:{enabled:true}},login_page:{enabled:false}});
  const index=prices.findIndex(p=>path==="/v1/prices/"+p);
  if(index>=0)return reply({...common,product:"prod_builder",id:prices[index],unit_amount:[1500,3500,7900][index],
    type:"recurring",recurring:{interval:"month",interval_count:1,usage_type:"licensed"}});
  res.writeHead(404).end();
}).listen(19723,"127.0.0.1");
