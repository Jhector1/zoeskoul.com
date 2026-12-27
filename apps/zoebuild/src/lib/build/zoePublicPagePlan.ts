import {isTanstackInspectableSource,tanstackLiteralPageSourcePath,tanstackPageUrl} from "./zoeTanstackSourcePolicy";

export const PUBLIC_PAGE_PLAN_ACTION="public-page-plan-selected";
const MAX_PLANNED_PAGES=24;
export function parseZoePublicPagePlan(value:unknown):readonly string[]{
  if(!Array.isArray(value)||value.length<1||value.length>MAX_PLANNED_PAGES||
    value.some(path=>typeof path!=="string"||tanstackLiteralPageSourcePath(path)===null)||new Set(value).size!==value.length)
    throw Error("INVALID_PUBLIC_PAGE_PLAN");
  return [...value] as string[];
}
export function readZoePublicPagePlan(observations:readonly {action:string;response:unknown}[]):readonly string[]|null{
  const plans=observations.filter(o=>o.action===PUBLIC_PAGE_PLAN_ACTION);
  if(!plans.length)return null;
  if(plans.length!==1)throw Error("INVALID_PUBLIC_PAGE_PLAN");
  return parseZoePublicPagePlan(plans[0]!.response);
}
/** Exact current source shape, not runtime proof. Nested index and flat file
 * names share the canonical TanStack route policy. Never treat generated
 * route trees, hash anchors, protected routes or a duplicate URL as coverage. */
export function missingZoePublicPages(plan:readonly string[],paths:readonly string[],read:(path:string)=>string|undefined):readonly string[]{
  return plan.filter(url=>{
    const matches=paths.filter(path=>tanstackPageUrl(path)===url);
    if(matches.length!==1)return true;
    const path=matches[0]!,content=read(path);
    return typeof content!=="string"||!isTanstackInspectableSource(path,content);
  });
}
