/** Browser delivery evidence is only a matching reply from the actual loaded
 * application window, at its expected origin, to a fresh document probe.
 * It is not proof of hydration, application correctness or authorization. */
export function isDevelopmentPreviewDeliveryAck(event:Pick<MessageEvent,"source"|"origin"|"data">,
    expected:Readonly<{source:Window;origin:string;nonce:string}>):boolean {
  return event.source===expected.source&&event.origin===expected.origin&&
    /^[a-f0-9]{32}$/.test(expected.nonce)&&event.data?.kind==="zoebuild-preview-delivery-ack"&&
    event.data.nonce===expected.nonce;
}
