import {domainToASCII} from "node:url";
import {ICANN_RULES,PRIVATE_RULES} from "./publicSuffixList.snapshot";
function rules(raw:string):ReadonlySet<string>{
 return new Set(raw.split("\n").map(rule=>{
  const prefix=rule.startsWith("!*")?"":rule.startsWith("!")?"!":rule.startsWith("*.")?"*.":"";
  const name=domainToASCII(rule.slice(prefix.length));return name?prefix+name:"";
 }).filter(Boolean));
}
const icann=rules(ICANN_RULES),privateRules=rules(PRIVATE_RULES);
function publicSuffix(host:string,set:ReadonlySet<string>):string{
 const labels=host.split(".");let best=1;
 for(let i=0;i<labels.length;i++){
  const name=labels.slice(i).join(".");
  if(set.has("!"+name))return labels.slice(i+1).join(".");
  if(set.has(name))best=Math.max(best,labels.length-i);
  if(i>0&&set.has("*."+name))best=Math.max(best,labels.length-i+1);
 }
 return labels.slice(-best).join(".");
}
function icannSite(host:string):string|null{
 const suffix=publicSuffix(host,icann),labels=host.split(".");
 const count=suffix.split(".").length;
 return labels.length>count?labels.slice(-(count+1)).join("."):null;
}
/** Public multi-tenant deployment requires an actual exact PRIVATE PSL rule.
 * An ordinary owned wildcard domain is not a browser cookie boundary. */
export function publicPreviewIsolationAllowed(editorHost:string,previewDomain:string):boolean{
 if(!privateRules.has(previewDomain)||previewDomain.includes("*")||previewDomain.includes("!"))return false;
 if(editorHost===previewDomain||editorHost.endsWith("."+previewDomain)||previewDomain.endsWith("."+editorHost))return false;
 const editorSite=icannSite(editorHost),previewSite=icannSite(previewDomain);
 return editorSite!==null&&previewSite!==null&&editorSite!==previewSite;
}
