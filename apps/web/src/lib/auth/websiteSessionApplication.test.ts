import {describe,expect,it} from "vitest";
import {getProductionAppOrigin,getLocalAppOrigin} from "@zoeskoul/app-config";
import {websiteSessionApplication} from "@zoeskoul/app-config/accounts";
describe("central browser application exchange",()=>{
  it("admits only exact browser-shell origins in the same deployment",()=>{
    for(const app of ["admin","student","teacher"] as const){
      expect(websiteSessionApplication(new URL(getProductionAppOrigin(app)+"/projects"),getProductionAppOrigin("website"))).toBe(true);
      expect(websiteSessionApplication(new URL(getLocalAppOrigin(app)),getLocalAppOrigin("website"))).toBe(true);
      expect(websiteSessionApplication(new URL(getLocalAppOrigin(app)),getProductionAppOrigin("website"))).toBe(false);
    }
    for(const origin of ["https://evil.example","https://admin.zoeskoul.com.evil.example",getProductionAppOrigin("zoebuild"),"https://name@admin.zoeskoul.com"])
      expect(websiteSessionApplication(new URL(origin),getProductionAppOrigin("website"))).toBe(false);
  });
});
