import {describe,expect,it} from "vitest";
import {DEFAULT_APP_PREFERENCES,parsePreferencesCookieValue,preferenceAppearanceScript,serializePreferencesCookieValue,writePreferenceSnapshotCookie} from "./index";
import {createPreferenceOperationQueue} from "./operationQueue";
function paint(cookie:string,storage:string|null,systemDark:boolean,initial="system"){
 const classes=new Set(["font-class","dark","light"]);
 const root={classList:{toggle:(key:string,on:boolean)=>on?classes.add(key):classes.delete(key)},dataset:{theme:initial},style:{colorScheme:""}};
 new Function("document","localStorage","matchMedia",preferenceAppearanceScript())({documentElement:root,cookie},{getItem:()=>storage},()=>({matches:systemDark}));
 return {theme:root.dataset.theme,scheme:root.style.colorScheme,classes:[...classes].sort()};
}
describe("one preference-driven first paint",()=>{
 it("explicit cookie beats stale storage and OS appearance across document navigations",()=>{
  for(const theme of ["light","dark"] as const)for(const systemDark of [true,false]){
   const cookie="zoeskoul.preferences="+serializePreferencesCookieValue({...DEFAULT_APP_PREFERENCES,theme});
   expect(parsePreferencesCookieValue(cookie.split("=")[1])?.theme).toBe(theme);
   expect(paint(cookie,theme==="light"?"dark":"light",systemDark)).toEqual({theme,scheme:theme,classes:["font-class",theme].sort()});
  }
 });
 it("uses legacy storage only without a valid cookie and follows system when selected",()=>{
  expect(paint("zoeskoul.preferences=invalid","light",true).theme).toBe("light");
  expect(paint("zoeskoul.preferences=v1.fr.s.16.1","light",true).theme).toBe("dark");
  expect(paint("zoeskoul.preferences=v2.en.s.16.1.0","dark",false).theme).toBe("light");
  expect(paint("",null,true).theme).toBe("dark");
 });
 it("writes a non-sensitive snapshot using the existing shared cookie scope",()=>{
  const doc={cookie:""};const prefs={...DEFAULT_APP_PREFERENCES,theme:"light" as const};
  writePreferenceSnapshotCookie(prefs,doc as Document,{hostname:"build.zoeskoul.com"} as Location);
  expect(doc.cookie).toContain("zoeskoul.preferences=v2.en.l.16.1.0");expect(doc.cookie).toContain("Domain=zoeskoul.com; Secure");
  writePreferenceSnapshotCookie(prefs,doc as Document,{hostname:"localhost"} as Location);expect(doc.cookie).not.toContain("Domain=");
 });
 it("serializes writes and invalidates an older response immediately",async()=>{
  const q=createPreferenceOperationQueue();const first=q.invalidate();let release!:()=>void;const gate=new Promise<void>(r=>{release=r});const calls:string[]=[];
  const a=q.enqueue(async()=>{calls.push("first");await gate;expect(q.isCurrent(first)).toBe(false);});
  const second=q.invalidate();const b=q.enqueue(async()=>{calls.push("second");expect(q.isCurrent(second)).toBe(true);});
  await Promise.resolve();expect(calls).toEqual(["first"]);release();await Promise.all([a,b]);expect(calls).toEqual(["first","second"]);
 });
 it("continues the queue after a failed write",async()=>{const q=createPreferenceOperationQueue();const bad=q.enqueue(async()=>{throw Error("network")});const next=q.enqueue(async()=>42);await expect(bad).rejects.toThrow("network");expect(await next).toBe(42);});
});
