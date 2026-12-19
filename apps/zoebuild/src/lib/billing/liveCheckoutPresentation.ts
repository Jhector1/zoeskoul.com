/** Only for read-only plan presentation, after the independently verified live
 * catalog has loaded. Never use this as authorization for a paid mutation.
 * A failed AI readiness check hides every offer, but cannot hide valid prices.
 */
export async function readLiveCheckoutPresentation<T>(assertReady:()=>void,readOffers:()=>Promise<readonly T[]>):Promise<{
  checkoutAvailability:"ready"|"temporarily_unavailable";
  freeCheckoutOffers:readonly T[];
}> {
  try { assertReady(); }
  catch { return {checkoutAvailability:"temporarily_unavailable",freeCheckoutOffers:[]}; }
  return {checkoutAvailability:"ready",freeCheckoutOffers:await readOffers()};
}
