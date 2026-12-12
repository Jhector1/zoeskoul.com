/** Persisted, provider-neutral authorization requirements. No tokens, URLs or executable actions. */
export type ConnectorRequirement=Readonly<{connectorId:string;capabilities:readonly string[];resourceHint:string|null}>;
export type ConnectorHandoff=Readonly<{requirements:readonly ConnectorRequirement[];imageRequired:boolean;pagePath:string|null}>;
const identifier=(x:unknown):x is string=>typeof x==="string"&&/^[a-z][a-z0-9_-]{0,63}$/.test(x);
function record(x:unknown):Record<string,unknown>|null{return x&&typeof x==="object"&&!Array.isArray(x)?x as Record<string,unknown>:null;}
export function parseConnectorRequirements(value:unknown):ConnectorRequirement[]|null{
 if(!Array.isArray(value)||value.length>8)return null;
 const seen=new Set<string>(),result:ConnectorRequirement[]=[];
 for(const item of value){const r=record(item);if(!r||Object.keys(r).sort().join(",")!=="capabilities,connectorId,resourceHint"||!identifier(r.connectorId)||seen.has(r.connectorId)||!Array.isArray(r.capabilities)||r.capabilities.length>32||!r.capabilities.every(identifier)||new Set(r.capabilities).size!==r.capabilities.length||!(r.resourceHint===null||typeof r.resourceHint==="string"&&/^[A-Za-z0-9._-]{1,253}$/.test(r.resourceHint)))return null;
  seen.add(r.connectorId);result.push({connectorId:r.connectorId,capabilities:[...r.capabilities].sort(),resourceHint:r.resourceHint as string|null});}
 return result.sort((a,b)=>a.connectorId.localeCompare(b.connectorId));
}
export function parseConnectorHandoff(value:unknown):ConnectorHandoff|null{
 const m=record(value);if(!m||Object.keys(m).sort().join(",")!=="imageRequired,pagePath,requirements"||typeof m.imageRequired!=="boolean"||!(m.pagePath===null||typeof m.pagePath==="string"&&m.pagePath.length<=256&&m.pagePath.length>0&&!/[\x00-\x20\x7f]/.test(m.pagePath)))return null;
 const requirements=parseConnectorRequirements(m.requirements);return requirements?.length?{requirements,imageRequired:m.imageRequired,pagePath:m.pagePath as string|null}:null;
}
export function readConnectorHandoff(meta:unknown){return parseConnectorHandoff(record(meta)?.connectorHandoff);}
export type ConnectorAuthorizationAdapter<C,S> = Readonly<{id:string;validate:(requirement:ConnectorRequirement)=>boolean;isAuthorized:(client:C,scope:S,requirement:ConnectorRequirement)=>Promise<boolean>;prepare:(client:C,scope:S,requirement:ConnectorRequirement)=>Promise<boolean>}>;
/** Immutable per-process adapter registry, independent of provider or transport. */
export function createConnectorAuthorizationRegistry<C,S,A extends ConnectorAuthorizationAdapter<C,S>>(adapters:readonly A[]){
 const entries=new Map<string,A>();for(const adapter of adapters){if(!identifier(adapter.id)||entries.has(adapter.id))throw Error("CONNECTOR_REGISTRY_INVALID");entries.set(adapter.id,adapter);}
 const validate=(requirements:readonly ConnectorRequirement[])=>{const checked=parseConnectorRequirements(requirements);return !!checked?.length&&checked.every(r=>entries.get(r.connectorId)?.validate(r)===true);};
 return {get:(id:string)=>entries.get(id),validate,
 async ready(client:C,scope:S,requirements:readonly ConnectorRequirement[]){if(!validate(requirements))throw Error("CONNECTOR_REQUIREMENT_UNSUPPORTED");for(const r of requirements)if(!await entries.get(r.connectorId)!.isAuthorized(client,scope,r))return false;for(const r of requirements)if(!await entries.get(r.connectorId)!.prepare(client,scope,r))return false;return true;}};
}

export type ConnectorConnectionOption=Readonly<{id:string;label:string}>;
const installationId=(x:unknown):x is string=>typeof x==="string"&&/^[A-Za-z0-9_-]{1,128}$/.test(x);
export function readConnectorSelection(value:unknown):string|null{const v=record(value);return v&&Object.keys(v).sort().join(",")==="installationId,kind"&&v.kind==="bind"&&installationId(v.installationId)?v.installationId:null;}
export type ConnectorAuthorizationView=Readonly<{name:string;description:string;state:"unavailable"|"authorization-required"|"authorized";accountLabel:string|null;canAuthorize:boolean;connections:readonly ConnectorConnectionOption[]}>;
export type ConnectorAuthorizationAction=Readonly<{kind:"redirect";url:string}>|Readonly<{kind:"bound"}>;
export function readConnectorAuthorizationView(value:unknown):ConnectorAuthorizationView|null{
 const v=record(value);if(!v||v.ok!==true||typeof v.name!=="string"||!v.name||v.name.length>80||typeof v.description!=="string"||v.description.length>400||!(v.state==="unavailable"||v.state==="authorization-required"||v.state==="authorized")||!(v.accountLabel===null||typeof v.accountLabel==="string"&&v.accountLabel.length<=253)||typeof v.canAuthorize!=="boolean")return null;
 if(!Array.isArray(v.connections)||v.connections.length>100)return null;
 const connections:ConnectorConnectionOption[]=[],seen=new Set<string>();
 for(const item of v.connections){const c=record(item);if(!c||Object.keys(c).sort().join(",")!=="id,label"||!installationId(c.id)||seen.has(c.id)||typeof c.label!=="string"||!c.label.trim()||c.label.length>253||/[\x00-\x1f\x7f]/.test(c.label))return null;seen.add(c.id);connections.push({id:c.id,label:c.label});}
 return {name:v.name,description:v.description,state:v.state,accountLabel:v.accountLabel as string|null,canAuthorize:v.canAuthorize,connections};
}
/** Only an authenticated server adapter supplies a redirect, never model output or chat text. */
export function readConnectorAuthorizationAction(value:unknown):ConnectorAuthorizationAction|null{
 const v=record(value),a=record(v?.authorization);if(v?.ok===true&&a?.kind==="bound"&&Object.keys(a).length===1)return {kind:"bound"};if(v?.ok!==true||!a||a.kind!=="redirect"||typeof a.url!=="string"||a.url.length>8192)return null;
 try{const u=new URL(a.url);if(u.protocol!=="https:"||u.username||u.password||u.port)return null;return {kind:"redirect",url:u.href};}catch{return null;}
}
