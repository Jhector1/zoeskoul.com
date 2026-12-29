export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.PAYMENT_RUN_WORKER === "1") {
    const { schedule } = await import("./worker");
    schedule();
  }
}
