import {beforeEach,describe,expect,it,vi} from "vitest";
import {createUserWithWelcome,dispatchPendingWelcome} from "./welcomeDelivery";
const mocks=vi.hoisted(()=>({transaction:vi.fn(),create:vi.fn(),find:vi.fn(),update:vi.fn(),createUser:vi.fn(),send:vi.fn()}));
vi.mock("server-only",()=>({}));
vi.mock("@zoeskoul/platform-server/prisma",()=>({prisma:{$transaction:mocks.transaction,platformWelcomeDelivery:{findUnique:mocks.find,updateMany:mocks.update}}}));
vi.mock("@zoeskoul/platform-auth",()=>({createPlatformAdapter:()=>({createUser:mocks.createUser})}));
vi.mock("@zoeskoul/platform-server/auth/signupContext",()=>({currentSignupContext:()=>({product:"zoebuild",locale:"fr"})}));
vi.mock("@zoeskoul/platform-server/email/welcomeEmail",()=>({sendWelcomeEmail:mocks.send}));
const user={id:"new-user",email:"new@example.test",name:"Alex",emailVerified:null};
const pending={userId:user.id,product:"zoebuild",locale:"fr",state:"pending",user};
beforeEach(()=>{
  vi.resetAllMocks();
  mocks.transaction.mockImplementation(fn=>fn({platformWelcomeDelivery:{create:mocks.create}}));
  mocks.createUser.mockResolvedValue(user);mocks.create.mockResolvedValue({});
  mocks.find.mockResolvedValue(pending);mocks.update.mockResolvedValue({count:1});
  mocks.send.mockResolvedValue({delivered:true,provider:"brevo",messageId:"provider-1"});
});
describe("lifetime welcome receipt authority",()=>{
  it("creates the welcome receipt in the same account transaction",async()=>{
    expect(await createUserWithWelcome(user)).toEqual(user);
    expect(mocks.transaction).toHaveBeenCalledTimes(1);
    expect(mocks.create).toHaveBeenCalledWith({data:{userId:user.id,product:"zoebuild",locale:"fr"}});
    expect(mocks.send).not.toHaveBeenCalled();
  });
  it("propagates a failed receipt insert to the account transaction",async()=>{
    mocks.create.mockRejectedValue(new Error("receipt insert failed"));
    await expect(createUserWithWelcome(user)).rejects.toThrow("receipt insert failed");
    expect(mocks.send).not.toHaveBeenCalled();
  });
  it.each([null,{...pending,state:"accepted"},{...pending,state:"unknown"},{...pending,state:"dispatching"}])("never resends a missing or non-pending receipt",async receipt=>{
    mocks.find.mockResolvedValue(receipt);
    await dispatchPendingWelcome(user.id);
    expect(mocks.send).not.toHaveBeenCalled();expect(mocks.update).not.toHaveBeenCalled();
  });
  it("only the winning claim may call the provider",async()=>{
    mocks.update.mockResolvedValueOnce({count:1}).mockResolvedValueOnce({count:0});
    await Promise.all([dispatchPendingWelcome(user.id),dispatchPendingWelcome(user.id)]);
    expect(mocks.send).toHaveBeenCalledTimes(1);
    expect(mocks.send).toHaveBeenCalledWith(expect.objectContaining({product:"zoebuild",locale:"fr"}));
    expect(mocks.update).toHaveBeenLastCalledWith(expect.objectContaining({data:expect.objectContaining({state:"accepted",providerMessageId:"provider-1"})}));
  });
  it("returns to pending only when no provider request was made",async()=>{
    mocks.send.mockResolvedValue({delivered:false,provider:"manual",reason:"not_configured"});
    await dispatchPendingWelcome(user.id);
    expect(mocks.update).toHaveBeenLastCalledWith(expect.objectContaining({data:{state:"pending",claimedAt:null,claimId:null}}));
  });
  it("records ambiguous delivery without automatic resend",async()=>{
    mocks.send.mockResolvedValue({delivered:false,provider:"brevo",reason:"provider_error"});
    await dispatchPendingWelcome(user.id);
    expect(mocks.update).toHaveBeenLastCalledWith(expect.objectContaining({data:expect.objectContaining({state:"unknown"})}));
  });
});
