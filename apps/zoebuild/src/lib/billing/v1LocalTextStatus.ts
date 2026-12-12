import "server-only";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {readBuilderFreeMonth} from "@zoeskoul/platform-server/ai-credits/ledger";
import {resolveBuildAccess,type BuildAccessSnapshot} from "@zoeskoul/build-application";
import {localProjectTextScope,resolveLocalProjectTextPolicy,LOCAL_PROJECT_TEXT_CANDIDATE} from "../build/v1LocalProjectTextBilling";
import {authorizeV1FreeTextOperation} from "./v1FreeWebsitePlanningAdmission";
import {readV1CapabilityScope,checkV1CapabilityScope} from "./v1FeatureAccess";

export type LocalTextStatus=Readonly<{state:"ready"|"blocked";funding:"free"|"paid";freeAvailableUnits:string|null;chat:boolean;website:boolean;edit:boolean}>;
const blocked=(funding:"free"|"paid"):LocalTextStatus=>({state:"blocked",funding,freeAvailableUnits:null,chat:false,website:false,edit:false});
/** Account-level observation only; no ownership, quota, input counting,
 * reservation or provider dispatch. Never modify canonical entitlement grants. */
export async function readLocalTextStatus(access:BuildAccessSnapshot):Promise<LocalTextStatus|null>{
  const userId=access.userId;
  if(!userId)return null;
  if(!localProjectTextScope(userId))return null;
  // This is a candidate lane only. The following funding proof must pass.
  const scope=access.entitlements.length===0?"free":"paid";
  let freeAvailableUnits:string|null=null;
  try{
    // Read the balance separately from execution readiness.
    if(scope==="free"){
      const month=await readBuilderFreeMonth({client:prisma,userId});
      if(month.kind!=="active")return blocked(scope);
      freeAvailableUnits=month.availableUnits;
    }
    await resolveLocalProjectTextPolicy({userId,fundingScope:scope==="free"?"free_generation":undefined,candidate:LOCAL_PROJECT_TEXT_CANDIDATE,at:new Date()});
    let chat:boolean,website:boolean,edit:boolean;
    if(scope==="free"){
      const [answer,plan,editing]=await Promise.all([authorizeV1FreeTextOperation(access,"answer"),authorizeV1FreeTextOperation(access,"plan"),authorizeV1FreeTextOperation(access,"edit")]);
      chat=answer.kind==="authorized";website=plan.kind==="authorized";edit=editing.kind==="authorized";
    }else{
      const policy=await readV1CapabilityScope(userId);
      if(policy.kind!=="paid_policy"||!policy.access)return blocked(scope);
      const grants=resolveBuildAccess(access);
      chat=grants.canEditWithAi&&!checkV1CapabilityScope(policy,"chat");
      website=grants.canGenerateWithAi&&!checkV1CapabilityScope(policy,"website");
      edit=grants.canEditWithAi&&!checkV1CapabilityScope(policy,"ai_edit");
    }
    return {state:chat||website||edit?"ready":"blocked",funding:scope,freeAvailableUnits,chat,website,edit};
  }catch{return {...blocked(scope),freeAvailableUnits};}
}
