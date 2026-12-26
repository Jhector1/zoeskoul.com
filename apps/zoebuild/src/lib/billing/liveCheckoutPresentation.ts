/** Only for read-only plan presentation, after the independently verified live
 * catalog has loaded. Never use this as authorization for a paid mutation.
 * Offer lookup failures leave the verified price display available.
 */
export async function readLiveCheckoutPresentation<T>(readOffers:()=>Promise<readonly T[]>):Promise<{
  checkoutAvailability:"ready"|"temporarily_unavailable";
  freeCheckoutOffers:readonly T[];
}> {
  try { return {checkoutAvailability:"ready",freeCheckoutOffers:await readOffers()}; }
  catch { return {checkoutAvailability:"temporarily_unavailable",freeCheckoutOffers:[]}; }
}
