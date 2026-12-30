import {vi,test,expect} from "vitest";
import {randomBytes} from "node:crypto";
import {fixture} from "../acceptance/invoice";
import {application,deliverApplications} from "./merchant/applications";
import {paymentWork,hash} from "./security";
import {registrationScope} from "./merchant/subscriptions";
import {authorizeSubscription} from "./platform/consent";
import {POST} from "./app/v2/applications/route";
import {applicationPayments,fulfillSubscription,type SubscriptionRequest,type SubscriptionEvent} from "@zoeskoul/provider-contracts";
const provider=vi.hoisted(()=>vi.fn());
vi.mock("stripe",()=>({default:class {constructor(){return provider()}}}));
test.runIf(process.env.PAYMENT_TEST_DATABASE==="isolated22")("scoped non-Builder recurring checkout, funding, lifecycle and signed revocation",async()=>{
 const db=new URL(process.env.DATABASE_URL!);
 expect([db.host,db.username,db.pathname,db.search]).toEqual(["127.0.0.2:5432","zoeskoul_payment","/zoeskoul",""]);
 vi.stubEnv("NODE_ENV","production");
 const key=()=>randomBytes(32).toString("hex");
 const {other,orderId,...ids}=JSON.parse(process.env.V22_FIXTURE!);
 const scope={...ids,applicationId:"fixture_recurring",generation:"2",environment:"live"};
 const continuityId=key(),subscriber=key(),suffix=key().slice(0,10),f=fixture(suffix);
 const plans=[{name:"standard",price:f.item.price.id,amount:1500,interval:"month"},
 {name:"plus",price:"price_higher",amount:2500,interval:"month"}];
 const product="sample_membership",providerProduct=f.item.price.product;
 const revision=hash(JSON.stringify([scope.applicationId,scope.tenantId,scope.projectId,scope.storeId,scope.connectionId,
   scope.environment,continuityId,product,providerProduct,"usd",plans.map(p=>[p.name,p.price,p.amount,p.interval])]));
 const config={scope,continuityId,requestKey:key(),eventKey:key(),endpoint:"https://fixture.invalid/events",
   actions:["subscription","entitlement","register"],operations:["plans","create","continue","verify","cancel","webResume","review","upgrade","downgrade","revoke"],
   catalog:{product,providerProduct,plans,revision}};
 const configure=(v:unknown)=>vi.stubEnv("PAYMENT_APPLICATIONS_JSON",JSON.stringify([v]));
 configure({...config,catalog:{...config.catalog,revision:key()}});
 expect(()=>application(scope.applicationId)).toThrow();
 configure(config);
 const row=application(scope.applicationId),scopeKey=registrationScope(row);
 const sdk=applicationPayments(scope,config.requestKey,(url,init)=>POST(new Request(url,init)),product);
 const metadata={zoeScope:scopeKey,zoeSubscriber:subscriber};
 const sub={...f.sub,metadata,latest_invoice:f.invoice.id,cancel_at_period_end:false};
 const checkoutAttemptId=key();
 const session={id:"cs_"+suffix,client_reference_id:hash(JSON.stringify([scopeKey,subscriber,checkoutAttemptId])),
   metadata,status:"open",url:"https://checkout.stripe.com/test",mode:"subscription",livemode:true,
   customer:sub.customer,subscription:sub.id,payment_status:"unpaid"};
 const create=vi.fn(async()=>session);
 const schedule=vi.fn(async()=>({id:"sched_example",phases:[{}, {items:[{price:"price_higher"}]}]}));
 provider.mockReturnValue({on(){},prices:{retrieve:async(price:string)=>({...f.item.price,id:price,
   unit_amount:plans.find(p=>p.price===price)!.amount,active:true,type:"recurring",recurring:{...f.item.price.recurring,usage_type:"licensed"}})},
   checkout:{sessions:{create,retrieve:async()=>session}},invoices:{retrieve:f.reader.retrieveInvoice,listLineItems:f.reader.listInvoiceLines},
   invoicePayments:{list:f.reader.listInvoicePayments},paymentIntents:{retrieve:f.reader.retrievePaymentIntent},
   subscriptions:{retrieve:async()=>sub,update:async(_:string,p:object)=>Object.assign(sub,p)},
   subscriptionSchedules:{create:async()=>({id:"sched_example",subscription:sub.id,phases:[{end_date:f.item.current_period_end,start_date:f.item.current_period_start}]}),update:schedule}});
 const run=<T>(fn:()=>Promise<T>)=>paymentWork("merchant",fn);
 const execute=async(operation:SubscriptionRequest["operation"],extra:SubscriptionRequest["parameters"]={},actor=scope.tenantId)=>{
    const {url}=await sdk.subscription({operation,parameters:{subscriber,...extra}});
    const u=new URL(url),token=u.hash.slice(1);
    const confirm=(challenge?:string)=>authorizeSubscription(new Request(u.origin+u.pathname,{method:"POST",
      headers:{origin:u.origin,cookie:"fixture=owner","content-type":"application/json"},body:JSON.stringify({token,challenge})}),
      operation==="webResume"?"web":"zoebuild",async()=>actor,{});
    const challenge=(await (await confirm()).json()).challenge;
    expect(challenge).toHaveLength(64);
    return confirm(challenge);
 };
 try{
   await sdk.register();
   const initial={priceId:plans[0].price,checkoutAttemptId};
   expect((await execute("create",initial)).status).toBe(200);
   expect((await execute("continue",initial)).status).toBe(200);
   expect(create).toHaveBeenCalledOnce();
   expect((await execute("continue",initial,other)).status).toBe(403);
   expect(await sdk.entitlement(subscriber)).toMatchObject({funded:false,status:"pending"});
   session.status="complete"; session.payment_status="paid";
   const applied:SubscriptionEvent[]=[];
   vi.stubGlobal("fetch",async(_:string,init:RequestInit)=>fulfillSubscription(scope,config.eventKey,String(init.body),
     new Headers(init.headers),fn=>fn({nonce:async()=>true,version:async()=>applied.at(-1)?.version??0,apply:async e=>{applied.push(e)}}),product));
   expect(await run(deliverApplications)).toMatchObject({failed:0});
   expect(applied.at(-1)).toMatchObject({product,funded:true,plan:"standard",revision});
   const accepted=applied.at(-1)!;
   const customer=f.invoice.customer;
   f.invoice.customer="cus_other";
   expect(await sdk.entitlement(subscriber)).toMatchObject({status:"restricted",funded:false});
   f.invoice.customer=customer;
   f.invoice.amount_paid--;
   expect(await sdk.entitlement(subscriber)).toMatchObject({status:"restricted",funded:false});
   f.invoice.amount_paid++;
   f.lines.has_more=true;
   expect(await sdk.entitlement(subscriber)).toMatchObject({status:"restricted",funded:false});
   f.lines.has_more=false;
   const restored=await sdk.entitlement(subscriber);
   expect(restored.funded).toBe(true);
   expect(restored.version).toBeGreaterThan(accepted.version);
   expect((await sdk.entitlement(subscriber)).version).toBe(restored.version);
   expect((await execute("cancel")).status).toBe(200);
   expect((await sdk.entitlement(subscriber)).status).toBe("ending");
   expect((await execute("webResume")).status).toBe(200);
   const target={priceId:plans[1].price};
   const {reviewBinding}=await (await execute("review",target)).json();
   expect((await execute("downgrade",{...target,reviewBinding})).status).toBe(403);
   expect((await execute("upgrade",{...target,reviewBinding:key()})).status).toBe(403);
   expect(schedule).not.toHaveBeenCalled();
   expect((await execute("upgrade",{...target,reviewBinding})).status).toBe(200);
   expect(schedule).toHaveBeenCalledOnce();
   f.charge.disputed=true;
   expect(await run(deliverApplications)).toMatchObject({failed:0});
   expect(applied.at(-1)).toMatchObject({product,funded:false,status:"restricted"});
   f.charge.disputed=false; f.charge.amount_refunded=1500;
   expect(await sdk.entitlement(subscriber)).toMatchObject({funded:false});
   expect((await execute("revoke")).status).toBe(200);
   expect(await sdk.entitlement(subscriber)).toMatchObject({funded:false,status:"ended"});
 }finally{vi.unstubAllGlobals();vi.unstubAllEnvs()}
},30000);
