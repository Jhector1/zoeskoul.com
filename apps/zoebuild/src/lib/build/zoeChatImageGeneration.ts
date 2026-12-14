import {ZoeAiCreditShortageError} from "../billing/creditShortage";
import {AI_IMAGE_PLAN_MESSAGE} from "./zoeAiBillingAction";
import type {ZoeImageIntent} from "./zoeSemanticIntent";
import {privateMediaPath} from "../../components/builder/projectMediaClient";

/** One dispatch using the existing logical chat attempt. No automatic retry. */
export async function requestZoeChatImage(input:{projectId:string;requestId:string;image:ZoeImageIntent;signal:AbortSignal},transport:typeof fetch=fetch):Promise<string> {
  const {projectId,requestId,image,signal}=input;
  if(!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(requestId) ||
     !image || (image.referenceAssetId !== undefined && (typeof image.referenceAssetId!=="string" || !/^asset_[a-f0-9]{32}$/.test(image.referenceAssetId))) || typeof image.prompt!=="string" || !image.prompt.trim() || image.prompt.length>4000 ||
     !["1:1","3:2","2:3"].includes(image.aspectRatio) || !["opaque","transparent"].includes(image.background))
    throw Error("Image request is invalid. No generation was sent.");
  signal.throwIfAborted();
  const endpoint=privateMediaPath(projectId)+"/generate";
  const uncertain="Image generation was not confirmed. Check Code → Assets before retrying. The provider may already have charged for the attempt.";
  let response:Response;
  try {
    response=await transport(endpoint,{method:"POST",credentials:"same-origin",signal,headers:{"Content-Type":"application/json"},
      body:JSON.stringify({requestId,kind:"image",prompt:image.prompt,aspectRatio:image.aspectRatio,background:image.background,quality:"low",...(image.referenceAssetId?{referenceAssetId:image.referenceAssetId}:{})})});
  } catch {signal.throwIfAborted();throw Error(uncertain);}
  const data=await response.json().catch(()=>null) as {ok?:boolean;code?:string;job?:{id?:string;state?:string;assetId?:string}}|null;
  signal.throwIfAborted();
  if(response.status===403&&data?.ok===false&&data.code==="BUILDER_V1_FEATURE_NOT_INCLUDED")throw Error(AI_IMAGE_PLAN_MESSAGE);
  if(response.status===402&&data?.ok===false&&data.code==="INSUFFICIENT_CREDITS")throw new ZoeAiCreditShortageError();
  if(response.status===503&&data?.ok===false&&data.code==="MEDIA_BILLING_PRICE_NOT_REVIEWED")throw Error("Image generation is awaiting reviewed pricing. No new image generation was started.");
  if(response.status===404 && data?.code==="MEDIA_GENERATION_DISABLED")throw Error("Image generation is not enabled for this account.");
  const expectedAssetId=`asset_${requestId.replaceAll("-","")}`;
  if(response.status!==200 || data?.ok!==true || data.job?.id!==requestId || data.job.state!=="completed" || data.job.assetId!==expectedAssetId)throw Error(uncertain);
  return expectedAssetId;
}
