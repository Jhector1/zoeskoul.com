import {deliverApplications} from "./merchant/applications";
import { prisma } from "@zoeskoul/db";
import { paymentWork, mode } from "./security";
import { sweep } from "./merchant/events";

export async function tick() {
  return paymentWork("merchant", async () => {
    const now = new Date();
    const row = await prisma.paymentAuthority.findUnique({ where: { domain: "merchant" } });
    if (row && row.environment !== mode()) throw Error("WORKER_ENVIRONMENT");
    await prisma.$executeRaw`DELETE FROM public.payment_consent WHERE expires<now()`;
    await prisma.paymentNonce.deleteMany({ where: { expiresAt: { lt: now } } });
    await prisma.paymentThrottle.deleteMany({ where: { expiresAt: { lt: now } } });
    await prisma.paymentAuthorization.deleteMany({ where: { expiresAt: { lt: now } } });
    if (row?.owner !== "payment") return {paused:true};
    const results = await sweep();
    return {...results, applications:await deliverApplications()};
  });
}
let scheduled = false;
export function schedule() {
  if (scheduled) return;
  scheduled = true;
  let stopping = false,
    failures = 0;
  const stop = () => {
    stopping = true;
  };
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
  const run = async () => {
    if (stopping) return;
    const start = Date.now();
    if(process.env.PAYMENT_MAIL_RECONCILE==="1"){
      try{
        const {reconcileMailPlans}=await import("./platform/mailResources");
        await paymentWork("platform",()=>reconcileMailPlans(prisma));
      }catch{console.warn(JSON.stringify({event:"payment.mail_reconciliation_deferred"}));}
    }
    try {
      const counts = await tick();
      failures = 0;
      console.info(JSON.stringify({ event: "payment.sweep", elapsedMs: Date.now() - start, ...counts }));
    } catch {
      failures = Math.min(failures + 1, 5);
      console.warn(JSON.stringify({ event: "payment.sweep_failed", failures }));
    }
    if (!stopping) setTimeout(run, 15000 * 2 ** failures).unref();
  };
  setTimeout(run, 5000).unref();
}
