import type {prepareStripeCommercePaymentReconciliation as prepare,PreparedStripeCommercePaymentReconciliation} from "../../../../payment/canonical/zoebuild/store/stripeCommerceReconciliation";
import {inspectStore,storeDelegated,settleStore} from "./paymentService";
export async function prepareStripeCommercePaymentReconciliation(input:Parameters<typeof prepare>[0]):Promise<PreparedStripeCommercePaymentReconciliation> {
  if (!await storeDelegated(input.environment)) throw Error("STORE_PAYMENT_FENCED");
  return {
    provider:"stripe",
    forOrder(order) {
      const inspect=async(ref:string,action:"inspect"|"expire")=>{
        if(ref!==order.paymentProviderRef)throw Error("STORE_ORDER_MISMATCH");
        return inspectStore(input,order.id,ref,action);
      };
      return {inspectPayment:ref=>inspect(ref,"inspect"),cancelPayment:ref=>inspect(ref,"expire")};
    },
    reconcilePaid:(_client,order)=>settleStore(input,order,"paid"),
    reconcileExpired:(_client,order)=>settleStore(input,order,"expired"),
  };
}
