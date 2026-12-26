import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
import {sendWelcomeEmail} from "./welcomeEmail";
import {sendTransactionalEmail} from "@zoeskoul/platform-server/email/transactionalEmail";

vi.mock("server-only",()=>({}));
vi.mock("@zoeskoul/platform-server/email/transactionalEmail",async importOriginal=>{
  const actual=await importOriginal<typeof import("@zoeskoul/platform-server/email/transactionalEmail")>();
  return {...actual,sendTransactionalEmail:vi.fn(async()=>({delivered:true,provider:"brevo",messageId:"welcome-test"}))};
});
beforeEach(()=>{
  vi.stubEnv("NODE_ENV","production");vi.stubEnv("VERCEL_ENV", "production");
  vi.stubEnv("NEXT_PUBLIC_WEBSITE_ORIGIN","");vi.stubEnv("NEXT_PUBLIC_ZOEBUILD_ORIGIN","");
  vi.stubEnv("ZOESKOUL_COMMERCE_ORIGIN","");vi.stubEnv("ZOESKOUL_MAIL_ORIGIN","");
  vi.stubEnv("ZOESKOUL_TRUSTED_BROWSER_ORIGINS","");
  vi.stubEnv("BREVO_WELCOME_FROM_EMAIL","welcome@zoeskoul.com");
  vi.stubEnv("BREVO_WELCOME_FROM_NAME","ZoeSkoul");
});
afterEach(()=>{vi.unstubAllEnvs();vi.clearAllMocks();});

describe("canonical welcome email",()=>{
  it("uses the existing verified welcome sender and only the signup product destination",async()=>{
    await sendWelcomeEmail({to:"reader@example.com",name:"Alex Example",product:"zoeskoul"});
    expect(sendTransactionalEmail).toHaveBeenCalledTimes(1);
    const [message]=vi.mocked(sendTransactionalEmail).mock.calls[0]!;
    expect(message.sender).toEqual({email:"welcome@zoeskoul.com",name:"ZoeSkoul"});
    expect(message.htmlContent).toContain('role="presentation"');
    expect(message.htmlContent).toContain("Welcome to ZoeSkoul, Alex!");
    expect(message.htmlContent).not.toContain("https://build.zoeskoul.com");
    expect(message.textContent).toContain("https://zoeskoul.com/en");
  });
  it("brands ZoeBuild signups and preserves the signup locale in its destination",async()=>{
    await sendWelcomeEmail({to:"reader@example.com",name:"Alex",product:"zoebuild",locale:"fr"});
    const [message]=vi.mocked(sendTransactionalEmail).mock.calls[0]!;
    expect(message.sender).toEqual({email:"welcome@zoeskoul.com",name:"ZoeBuild"});
    expect(message.subject).toBe("Welcome to ZoeBuild, Alex!");
    expect(message.htmlContent).toContain("https://build.zoeskoul.com/fr/projects");
    expect(message.textContent).not.toContain("Start learning:");
  });
  it.each([["zoecommerce","ZoeCommerce","https://commerce.example.test"],["zoemail","ZoeMail","https://mail.example.test"]] as const)("uses an explicitly approved %s origin",async(product,name,origin)=>{
    vi.stubEnv(product==="zoemail"?"ZOESKOUL_MAIL_ORIGIN":"ZOESKOUL_COMMERCE_ORIGIN",origin);
    vi.stubEnv("ZOESKOUL_TRUSTED_BROWSER_ORIGINS",origin);
    await sendWelcomeEmail({to:"reader@example.com",product});
    const [message]=vi.mocked(sendTransactionalEmail).mock.calls[0]!;
    expect(message.subject).toBe(`Welcome to ${name}!`);
    expect(message.htmlContent).toContain(origin+"/");
  });
  it("escapes untrusted display names",async()=>{
    await sendWelcomeEmail({to:"reader@example.com",name:"<script>alert(1)</script>"});
    const [message]=vi.mocked(sendTransactionalEmail).mock.calls[0]!;
    expect(message.htmlContent).not.toContain("<script>");
    expect(message.htmlContent).toContain("&lt;script&gt;");
  });
  it("does not send an unconfigured preview or future product email",async()=>{
    vi.stubEnv("VERCEL_ENV","preview");
    expect(await sendWelcomeEmail({to:"reader@example.com",product:"zoebuild"})).toEqual({delivered:false,provider:"manual",reason:"not_configured"});
    expect(await sendWelcomeEmail({to:"reader@example.com",product:"zoemail"})).toEqual({delivered:false,provider:"manual",reason:"not_configured"});
    expect(sendTransactionalEmail).not.toHaveBeenCalled();
  });
  it("keeps a friendly generic greeting for an account without a display name",async()=>{
    await sendWelcomeEmail({to:"reader@example.com",name:null});
    const [message]=vi.mocked(sendTransactionalEmail).mock.calls[0]!;
    expect(message.subject).toBe("Welcome to ZoeSkoul!");
  });
});
