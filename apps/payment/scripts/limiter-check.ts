import { sendPayment } from "@zoeskoul/platform-server/payment";

async function verify() {
  const path = "/internal/worker/limiter";
  const origin = process.env.PAYMENT_INTERNAL_ORIGIN;
  if (origin !== "https://payment-internal.zoeskoul.com:8443" ||
      process.env.PAYMENT_ENVIRONMENT !== "live" ||
      process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0" ||
      Object.keys(process.env).some(k => /STRIPE|^DATABASE_URL$|^UPSTASH|^PAYMENT_KEY_(?!WORKER$)/.test(k)))
    throw Error();
  const res = await sendPayment("worker", path, new Request(origin + path, { method: "POST" }));
  if (res.status !== 200 || (await res.json()).limiter !== "verified") throw Error();
  console.log("PAYMENT_LIMITER_VERIFIED");
}
verify().catch(() => {
  console.error("PAYMENT_LIMITER_NOT_VERIFIED");
  process.exitCode = 1;
});
