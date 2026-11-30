import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
const f=vi.hoisted(()=>({transaction:vi.fn(),project:vi.fn(),existing:vi.fn(),active:vi.fn(),slots:vi.fn(),create:vi.fn()}));
vi.mock("@zoeskoul/platform-server/prisma",()=>({prisma:{$transaction:f.transaction}}));
vi.mock("@zoeskoul/db",()=>({Prisma:{TransactionIsolationLevel:{Serializable:"Serializable"}}}));
import {claimMediaPilotJob} from "./zoeMediaPilotJobStore";
const input={id:"a1234567-1234-4234-8234-123456789abc",ownerId:"owner",buildProjectId:"project",providerId:"gemini",modelId:"model",fingerprint:"fingerprint",kind:"video",aspectRatio:"16:9",durationSeconds:5} as const;
const existing={...input,requestSha256:input.fingerprint,state:"failed",dailySlot:3};
beforeEach(()=>{
  vi.resetAllMocks();vi.stubEnv("ZOEBUILD_MEDIA_PILOT_DAILY_LIMIT","20");vi.stubEnv("ZOEBUILD_VIDEO_PILOT_DAILY_LIMIT","10");
  f.project.mockResolvedValue({id:input.buildProjectId});f.existing.mockResolvedValue(null);f.active.mockResolvedValue(null);
  f.slots.mockResolvedValue([{dailySlot:1,kind:"image"},{dailySlot:2,kind:"image"},{dailySlot:3,kind:"video"}]);
  f.create.mockImplementation(async({data})=>data);
  f.transaction.mockImplementation(async fn=>fn({buildProject:{findFirst:f.project},buildMediaGenerationJob:{findUnique:f.existing,findFirst:f.active,findMany:f.slots,create:f.create}}));
});
afterEach(()=>vi.unstubAllEnvs());
describe("accelerated durable quota claim",()=>{
  it("allocates a new slot after the three existing attempts in a serializable transaction",async()=>{
    expect(await claimMediaPilotJob(input)).toMatchObject({fresh:true,job:{dailySlot:4,state:"dispatching"}});
    expect(f.transaction).toHaveBeenCalledWith(expect.any(Function),{isolationLevel:"Serializable"});
    expect(f.slots).toHaveBeenCalledWith(expect.objectContaining({where:{ownerId:input.ownerId,utcDay:new Date().toISOString().slice(0,10)}}));
    expect(f.create).toHaveBeenCalledTimes(1);
  });
  it("never claims again for an identical existing request",async()=>{
    f.existing.mockResolvedValue(existing);expect(await claimMediaPilotJob(input)).toEqual({fresh:false,job:existing});
    expect(f.slots).not.toHaveBeenCalled();expect(f.create).not.toHaveBeenCalled();
  });
  it("rejects a conflicting request identity",async()=>{
    f.existing.mockResolvedValue({...existing,ownerId:"other"});
    await expect(claimMediaPilotJob(input)).rejects.toMatchObject({code:"MEDIA_PILOT_REQUEST_CONFLICT",status:409});expect(f.create).not.toHaveBeenCalled();
  });
  it("blocks a second active video even with accelerated quotas",async()=>{
    f.active.mockResolvedValue({id:"other-video"});await expect(claimMediaPilotJob(input)).rejects.toMatchObject({code:"MEDIA_VIDEO_ACTIVE_JOB",status:409});expect(f.create).not.toHaveBeenCalled();
  });
  it("fails closed for invalid settings",async()=>{
    vi.stubEnv("ZOEBUILD_VIDEO_PILOT_DAILY_LIMIT","100");await expect(claimMediaPilotJob(input)).rejects.toMatchObject({code:"MEDIA_PILOT_QUOTA_CONFIG_INVALID",status:503});expect(f.create).not.toHaveBeenCalled();
  });
});
