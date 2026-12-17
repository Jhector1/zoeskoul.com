import {describe,expect,it} from "vitest";
import {isDevelopmentPreviewDeliveryAck} from "./reactDevelopmentPreviewDocumentVerification";
const source={} as Window,other={} as Window,origin="https://p-one.preview.test",nonce="a".repeat(32);
const expected={source,origin,nonce};
const event={source,origin,data:{kind:"zoebuild-preview-delivery-ack",nonce}};
describe("native document delivery handshake",()=>{
  it("accepts only the current window, exact origin and probe",()=>{
    expect(isDevelopmentPreviewDeliveryAck(event,expected)).toBe(true);
    for(const candidate of [{...event,source:other},{...event,source:null},{...event,origin:"null"},
      {...event,origin:"https://p-two.preview.test"},{...event,data:{...event.data,nonce:"b".repeat(32)}},
      {...event,data:{kind:"other",nonce}},{...event,data:null}])
      expect(isDevelopmentPreviewDeliveryAck(candidate,expected)).toBe(false);
  });
  it("rejects invalid probe nonce",()=>{
    expect(isDevelopmentPreviewDeliveryAck({...event,data:{...event.data,nonce:"bad"}},{...expected,nonce:"bad"})).toBe(false);
  });
});
