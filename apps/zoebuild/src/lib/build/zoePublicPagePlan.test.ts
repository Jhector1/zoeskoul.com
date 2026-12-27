import {describe,it,expect} from "vitest";
import {parseZoePublicPagePlan,readZoePublicPagePlan,missingZoePublicPages,PUBLIC_PAGE_PLAN_ACTION} from "./zoePublicPagePlan";
const page=(url:string)=>`export const Route=createFileRoute('${url}')({component:Page}); function Page(){return null;}`;
describe("ordinary public page planning",()=>{
 it("requires canonical unique literal public routes",()=>{
  expect(parseZoePublicPagePlan(["/","/work","/about","/contact"])).toEqual(["/","/work","/about","/contact"]);
  for(const plan of [[],["/work","/work"],["/api/private"],["/#work"],["/work/$slug"],["../work"],Array.from({length:25},(_,i)=>`/p-${i}`)])expect(()=>parseZoePublicPagePlan(plan)).toThrow();
 });
 it("checks actual staged route shape, including nested indexes, not links or filenames alone",()=>{
  const files:Record<string,string>={"src/routes/index.tsx":page("/"),"src/routes/work/index.tsx":page("/work/"),"src/routes/contact.tsx":page("/wrong"),"src/components/About.tsx":"export function About(){}"};
  const plan=["/","/work","/about","/contact"];
  const missing=()=>missingZoePublicPages(plan,Object.keys(files),p=>files[p]);
  expect(missing()).toEqual(["/about","/contact"]);
  files["src/routes/about.tsx"]=page("/about");files["src/routes/contact.tsx"]=page("/contact");expect(missing()).toEqual([]);
  files["src/routes/work.tsx"]=page("/work");expect(missing()).toEqual(["/work"]);
 });
 it("recovers exactly one persisted plan and rejects ambiguity",()=>{
  const row={action:PUBLIC_PAGE_PLAN_ACTION,response:["/about","/contact"]};
  expect(readZoePublicPagePlan([{action:"read",response:{}},row])).toEqual(row.response);
  expect(()=>readZoePublicPagePlan([row,row])).toThrow();
  expect(readZoePublicPagePlan([])).toBeNull();
 });
});
