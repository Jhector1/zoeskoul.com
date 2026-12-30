import {sendPayment} from "@zoeskoul/platform-server/payment";

async function once() {
  const origin=process.env.PAYMENT_INTERNAL_ORIGIN;
  if (!origin || !/^https:\/\/[a-z0-9.-]+(:[0-9]+)?$/.test(origin) ||
    !/^[a-f0-9]{64}$/.test(process.env.PAYMENT_KEY_WORKER??"") ||
    Object.keys(process.env).some(k=>/^PAYMENT_KEY_(?!WORKER$)|STRIPE|^DATABASE_URL$|^PAYMENT_VAULT/.test(k)))
    throw Error("WORKER_CUSTODY");
  const path="/internal/worker";
  for(const method of ["POST","GET"]){
    const res=await sendPayment("worker",path,new Request(origin+path,{method}));
    if(!res.ok)throw Error("WORKER_REJECTED");
    const result=await res.json();
    if(method==="POST"){
      if(result.paused || result.applications?.failed!==0)throw Error("DELIVERY_INCOMPLETE");
    }else{
      for(const name of ["queued","dead","review","connections","refunds","backlog"])
        if(!Number.isSafeInteger(result[name]) || result[name]<0)throw Error("INVALID_RESULT");
      console.log(JSON.stringify({queued:result.queued,dead:result.dead,review:result.review,
        connections:result.connections,refunds:result.refunds,backlog:result.backlog}));
      if(result.dead>0)throw Error("DEAD_LETTER");
    }
  }
}
once().catch(()=>{console.error("PAYMENT_WORKER_CHECK_REQUIRED");process.exitCode=1});
