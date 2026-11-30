import {describe,expect,it} from "vitest";
import {chooseMediaPilotSlot,readMediaPilotLimits} from "./zoeMediaPilotQuota";
const accelerated={ZOEBUILD_MEDIA_PILOT_DAILY_LIMIT:"20",ZOEBUILD_VIDEO_PILOT_DAILY_LIMIT:"10"};
const slots=(count:number,kind="video")=>Array.from({length:count},(_,i)=>({dailySlot:i+1,kind}));
describe("operator media pilot quotas",()=>{
  it("preserves conservative defaults",()=>expect(readMediaPilotLimits({})).toEqual({media:3,video:1}));
  it("accepts explicit accelerated quotas",()=>expect(readMediaPilotLimits(accelerated)).toEqual({media:20,video:10}));
  it("rejects unsafe or inconsistent settings",()=>{
    for(const v of ["","0","-1","1.5","01"," 2","1e1","Infinity","21"]){
      expect(()=>readMediaPilotLimits({...accelerated,ZOEBUILD_MEDIA_PILOT_DAILY_LIMIT:v})).toThrow("MEDIA_PILOT_QUOTA_CONFIG_INVALID");
    }
    expect(()=>readMediaPilotLimits({...accelerated,ZOEBUILD_VIDEO_PILOT_DAILY_LIMIT:"11"})).toThrow();
    expect(()=>readMediaPilotLimits({ZOEBUILD_VIDEO_PILOT_DAILY_LIMIT:"4"})).toThrow();
  });
  it("counts the existing failed video claim without blocking the second accelerated attempt",()=>{
    const existing=[{dailySlot:1,kind:"image"},{dailySlot:2,kind:"image"},{dailySlot:3,kind:"video",state:"failed"}];
    expect(chooseMediaPilotSlot(existing,"video",readMediaPilotLimits({}))).toEqual({code:"MEDIA_VIDEO_DAILY_LIMIT"});
    expect(chooseMediaPilotSlot(existing,"video",readMediaPilotLimits(accelerated))).toEqual({dailySlot:4});
  });
  it("enforces independent video and total limits",()=>{
    const limits=readMediaPilotLimits(accelerated);
    expect(chooseMediaPilotSlot(slots(10),"video",limits)).toEqual({code:"MEDIA_VIDEO_DAILY_LIMIT"});
    expect(chooseMediaPilotSlot(slots(10),"image",limits)).toEqual({dailySlot:11});
    expect(chooseMediaPilotSlot(slots(20,"image"),"video",limits)).toEqual({code:"MEDIA_PILOT_DAILY_LIMIT"});
  });
  it("allocates the highest permitted slot and never exceeds it",()=>{
    const limits=readMediaPilotLimits(accelerated);
    expect(chooseMediaPilotSlot(slots(19,"image"),"image",limits)).toEqual({dailySlot:20});
    expect(chooseMediaPilotSlot(slots(20,"image"),"image",limits)).toEqual({code:"MEDIA_PILOT_DAILY_LIMIT"});
  });
  it("counts old high-numbered slots after lowering configuration and uses free slots",()=>{
    const limits={media:3,video:1};
    expect(chooseMediaPilotSlot([{dailySlot:20,kind:"image"},{dailySlot:1,kind:"image"}],"image",limits)).toEqual({dailySlot:2});
    expect(chooseMediaPilotSlot([{dailySlot:20,kind:"image"},{dailySlot:19,kind:"image"},{dailySlot:18,kind:"image"}],"image",limits)).toEqual({code:"MEDIA_PILOT_DAILY_LIMIT"});
  });
});
