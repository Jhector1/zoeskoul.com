import {parseBrowserFunctionalChecks,type BrowserFunctionalChecks} from "./browserFunctionalChecks";
/** Server-authored rendering probe. No click, fill, arbitrary URL or mutation.
 * The digest identifies the plan, never a successful business workflow. */
export const STANDALONE_RENDER_SMOKE_MODE = "render-smoke-v1" as const;
export const STANDALONE_RENDER_SMOKE_CHECKS:BrowserFunctionalChecks = parseBrowserFunctionalChecks([{op:"navigate",path:"/"},{op:"assert-route",path:"/"}]);
export const STANDALONE_RENDER_SMOKE_SHA256 = "c37ad2803139568641e2c951472201a75b1cb33cb53b26e8a33f49d4f79a4494";
export const STANDALONE_SKIPPED_READBACK_SHA256 = "8d7c7604d5048279deb18ba91c2480d1bbe20f2f6fd9b6eebfacea8d9a4fd128";
export function isStandaloneRenderSmokeChecks(value:unknown):boolean {
 try{return JSON.stringify(parseBrowserFunctionalChecks(value))===JSON.stringify(STANDALONE_RENDER_SMOKE_CHECKS);}catch{return false;}
}
export function parseStandaloneRuntimeChecks(value:unknown){
 const checks=parseBrowserFunctionalChecks(value);
 const renderSmoke=isStandaloneRenderSmokeChecks(checks);
 if(!renderSmoke&&!checks.some(step=>step.op==="click"))throw Error("APP_DATABASE_RUNTIME_PLAN_DENIED");
 return {checks,renderSmoke};
}
/** Strictly separate the two outcomes at the authenticated Runner boundary. */
export type StandaloneRenderSmokeEvidence=Readonly<{
 verificationMode:typeof STANDALONE_RENDER_SMOKE_MODE;
 runtimeSmoke:"passed";browserSmoke:"passed";databaseConnectivity:"passed";
}>;
export function standaloneRenderSmokeEvidence():StandaloneRenderSmokeEvidence {
 return Object.freeze({verificationMode:STANDALONE_RENDER_SMOKE_MODE,runtimeSmoke:"passed",browserSmoke:"passed",databaseConnectivity:"passed"});
}
export function isStandaloneRenderSmokeEvidence<T>(value:T):value is T & StandaloneRenderSmokeEvidence {
 if(!value||typeof value!=="object"||Array.isArray(value))return false;
 const v=value as Record<string,unknown>;
 return v.verificationMode===STANDALONE_RENDER_SMOKE_MODE&&v.runtimeSmoke==="passed"&&v.browserSmoke==="passed"&&v.databaseConnectivity==="passed";
}
