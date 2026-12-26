import {describe,it,expect,vi} from "vitest";
const resolve=vi.hoisted(()=>vi.fn());
vi.mock("./zoeProductionBillingGate",()=>({resolveProductionTextOperation:resolve}));
import {resolveFirstReviewedPaidEditModel} from "./firstReviewedPaidEditModelV12J16B";

describe("edit selection",()=>{
  it.each([true,false])("pins exactly the reviewed edit model for free=%s",free=>{
    const at=new Date();
    const candidate={provider:"deepseek",model:"unit-deepseek"};
    resolve.mockReturnValueOnce({candidate});
    expect(resolveFirstReviewedPaidEditModel(at,free)).toEqual(candidate);
    expect(resolve).toHaveBeenLastCalledWith(free?"freeEdit":"paidEdit",{at});
  });
  it("propagates refusal without substitution",()=>{
    resolve.mockImplementationOnce(()=>{throw Error("AI_BILLING_OPERATIONS_NOT_APPROVED")});
    expect(()=>resolveFirstReviewedPaidEditModel()).toThrow("AI_BILLING_OPERATIONS_NOT_APPROVED");
  });
});
