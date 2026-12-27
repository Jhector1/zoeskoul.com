import {parseZoeDatabaseRecordQuery,type ZoeDatabaseRecordQuery} from "./zoeDatabaseRecordQuery";
import {normalizeDatabaseRecordProposal} from "./zoeDatabaseRecordProposal";
import {parseConnectorRequirements,type ConnectorRequirement} from "../integrations/connectorAuthorizationContract";
import {parseZoeClarificationChoices} from "./zoeChatInteraction";
/** Server-owned semantic intent vocabulary. These values are routing hints, not permissions. */
export const ZOE_INTENT_ACTIONS = ["edit", "full_rebuild", "provider_settings", "answer", "clarify"] as const;
import {isZoeVideoPlacementUsage,isZoeImagePlacementUsage,type ZoeReferencePlacementUsage} from "./zoeVideoReferencePlacement";
import {readZoeChatGeneratedImage} from "./zoeChatGeneratedImage";
import {ZoeIntentContractError} from "./zoeIntentFailureDiagnostic";
import {isZoeReactPageRoute} from "./zoeReactRouteEdits";
import {MAX_TANSTACK_PUBLIC_PAGE_URL_LENGTH,tanstackLiteralPageSourcePath} from "./zoeTanstackSourcePolicy";
export const ZOE_INTENT_PAGE_PATHS = ["none", "about.html", "privacy.html", "terms.html", "contact.html", "faq.html"] as const;

export const ZOE_MEDIA_INTENT_ACTIONS = ["generate_image", "edit_image", "place_image", "generate_video"] as const;
export type ZoeIntentAction = (typeof ZOE_INTENT_ACTIONS)[number] | (typeof ZOE_MEDIA_INTENT_ACTIONS)[number] | "place_video" | "standalone_draft" | "file_inventory";
export type ZoeImageIntent = Readonly<{prompt:string;aspectRatio:"1:1"|"3:2"|"2:3";background:"opaque"|"transparent";referenceAssetId?:string}>;
export type ZoeVideoIntent = Readonly<{prompt:string;aspectRatio:"16:9"|"9:16";durationSeconds:5|10;resolution?:"360p"|"720p";referenceAssetId?:string}>;
export type ZoeIntentPagePath = string;
export const ZOE_RUNTIME_SUPPORT = ["supported", "unsupported", "not-applicable"] as const;
export const ZOE_CONVERSATION_MODES = ["discuss", "act"] as const;
export type ZoeSemanticIntent = Readonly<{
  action: ZoeIntentAction;
  pagePath: ZoeIntentPagePath;
  /** Explicit new public page intent, not merely a named content section. */
  createPage?: true;
  provider: string;
  reply: string;
  clarificationChoices?:readonly string[];
  publicResearch?:true;
  databaseRecordProposal?:string;
  databaseRecordQuery?:ZoeDatabaseRecordQuery;
  image?: ZoeImageIntent;
  video?: ZoeVideoIntent;
  imagePlacement?: "website";
  agentImageGenerationRequired?: true;
  connectorRequirements?:readonly ConnectorRequirement[];
  placementAssetId?: string;
  placementUsage?: ZoeReferencePlacementUsage;
}>;

/** References come from complete assistant receipts in the frozen recent chat.
 * They are hints only; the asset reader independently authorizes ownership. */
export function recentZoeImageReferences(conversation:readonly {role:string;text:string}[],projectId:string):string[] {
  return [...new Set(conversation.flatMap(turn=>{
    const receipt=readZoeChatGeneratedImage(turn.role,turn.text,projectId);
    return receipt?[receipt.assetId]:[];
  }))].slice(-6);
}

/** A disabled capability is not a selectable action, even in forged model output. */
function allowedIntentActions(imageEnabled:boolean,videoEnabled:boolean,videoPlacementEnabled:boolean,creditMedia=false,standaloneDraftAvailable=false,imageReferencePlacementEnabled=false,projectFilesAvailable=false): ZoeIntentAction[] {
  return [...ZOE_INTENT_ACTIONS,
    ...(projectFilesAvailable?["file_inventory"] as const:[]),
    ...(standaloneDraftAvailable?["standalone_draft"] as const:[]),
    ...(imageEnabled ? ["generate_image", "edit_image"] as const : []),
    ...(imageReferencePlacementEnabled || (imageEnabled && !creditMedia) ? ["place_image"] as const : []),
    ...(videoEnabled ? ["generate_video"] as const : []),
    ...(videoPlacementEnabled ? ["place_video"] as const : [])];
}

export function parseZoeSemanticIntent(input: unknown, mediaEnabled = false, referenceIds:readonly string[] = [], videoEnabled = false, videoPlacementEnabled = false, videoReferences:readonly string[] = [], imageReferencePlacementEnabled = false, imageEnabled = mediaEnabled, creditMedia = false, agentImageGenerationAvailable = false, standaloneDraftAvailable = false, projectFilesAvailable = false, databaseProposalAvailable = false, tanstackPages = false): ZoeSemanticIntent {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new ZoeIntentContractError("object");
  const value = input as Record<string, unknown>;
  if (!(allowedIntentActions(imageEnabled && mediaEnabled,videoEnabled,videoPlacementEnabled,creditMedia,standaloneDraftAvailable,imageReferencePlacementEnabled,projectFilesAvailable) as readonly unknown[]).includes(value.action))
    throw new ZoeIntentContractError("action");
  // Use the registered stack's route policy. Legacy routes stay unchanged.
  if (!(typeof value.pagePath === "string" && (value.pagePath === "none" ||
      (tanstackPages ? tanstackLiteralPageSourcePath(value.pagePath) !== null :
        value.pagePath === "/" || ZOE_INTENT_PAGE_PATHS.includes(value.pagePath as typeof ZOE_INTENT_PAGE_PATHS[number]) || isZoeReactPageRoute(value.pagePath)))))
    throw new ZoeIntentContractError("page_path");
  if (typeof value.provider !== "string" || value.provider.length > 120)
    throw new ZoeIntentContractError("provider");
  if (typeof value.reply !== "string" || (value.action === "clarify" && value.reply.length > 2_000))
    throw new ZoeIntentContractError("reply");
  // Classification is NOT a content-generation surface. The provider may
  // still include speculative answer text; discard it without a 503 or
  // returning unvalidated content to the browser.
  const choices=value.clarificationChoices===undefined?[]:parseZoeClarificationChoices(value.clarificationChoices);
  if(!choices||(choices.length>0&&(value.action!=="clarify"||choices.length<2)))throw new ZoeIntentContractError("reply");
  if (value.runtimeSupport !== undefined &&
      !ZOE_RUNTIME_SUPPORT.includes(value.runtimeSupport as typeof ZOE_RUNTIME_SUPPORT[number]))
    throw new ZoeIntentContractError("runtime_support");
  // Independently model-led: not a local keyword matcher or untrusted client flag.
  // Missing or invalid phase fails closed before editing; live JSON schema requires it.
  if (!ZOE_CONVERSATION_MODES.includes(value.conversationMode as typeof ZOE_CONVERSATION_MODES[number]))
    throw new ZoeIntentContractError("conversation_mode");
  if (value.action !== "edit" && value.pagePath !== "none") throw new ZoeIntentContractError("action_page_scope");
  if (value.createPage !== undefined && (typeof value.createPage !== "boolean" || !tanstackPages ||
      (value.createPage && value.action !== "edit")))
    throw new ZoeIntentContractError("action_page_scope");
  // The literal page flag is only a routing hint. A project-wide edit has no
  // single page to create; preserve the full instruction for the existing agent.
  const creation = value.createPage === true && value.pagePath !== "none" ? {createPage:true as const} : {};
  if (value.action !== "provider_settings" && value.provider !== "") throw new ZoeIntentContractError("action_provider_scope");
  // Query fields must never survive a mixed or unsupported action, even if
  // the ordinary semantic action would otherwise be coerced to an answer.
  if(value.databaseRecordQuery!==undefined&&value.databaseRecordQuery!==""){
    const queryRequirements=parseConnectorRequirements(value.connectorRequirements??[]);
    if(!databaseProposalAvailable||value.action!=="answer"||value.conversationMode!=="act"||value.runtimeSupport==="unsupported"||choices.length||value.reply!==""||(agentImageGenerationAvailable&&value.agentImageGenerationRequired!==false)||(value.agentImageGenerationRequired!==undefined&&value.agentImageGenerationRequired!==false)||!queryRequirements||queryRequirements.length||value.databaseRecordCommand!==undefined&&value.databaseRecordCommand!=="")throw new ZoeIntentContractError("reply");
    const query=parseZoeDatabaseRecordQuery(value.databaseRecordQuery);if(!query)throw new ZoeIntentContractError("reply");
    return {action:"answer",pagePath:"none",provider:"",reply:"",databaseRecordQuery:query};
  }
  // Semantic model output is not authority to silently translate an explicitly
  // requested unsupported runtime into a React/Vite edit. The separate answer
  // route explains the incompatibility; no edit generation is dispatched.
  if ((value.runtimeSupport === "unsupported" &&
       (value.action === "standalone_draft" || value.action === "edit" || value.action === "full_rebuild" || value.action === "generate_image" || value.action === "edit_image" || value.action === "place_image" || value.action === "generate_video" || value.action === "place_video")) ||
      (value.conversationMode === "discuss" &&
       (value.action === "standalone_draft" || value.action === "edit" || value.action === "full_rebuild" || value.action === "provider_settings" ||
        value.action === "generate_image" || value.action === "edit_image" || value.action === "place_image" || value.action === "generate_video" || value.action === "place_video"))) {
    // A conversation or hypothetical request cannot authorize source inspection,
    // full regeneration or provider navigation even if action disagrees.
    return {action: "answer", pagePath: "none", provider: "", reply: ""};
  }
  if (agentImageGenerationAvailable && typeof value.agentImageGenerationRequired !== "boolean")
    throw new ZoeIntentContractError("agent_image_requirement");
  if (value.agentImageGenerationRequired !== undefined && typeof value.agentImageGenerationRequired !== "boolean")
    throw new ZoeIntentContractError("agent_image_requirement");
  const requirements=parseConnectorRequirements(value.connectorRequirements??[]);
  if(!requirements||requirements.length&&value.action!=="edit")throw new ZoeIntentContractError("action_provider_scope");
  if(value.databaseRecordCommand!==undefined&&value.databaseRecordCommand!==""){
    if(!databaseProposalAvailable||value.action!=="clarify"||value.conversationMode!=="act"||value.runtimeSupport==="unsupported"||choices.length||requirements.length||value.agentImageGenerationRequired===true||value.reply!=="")throw new ZoeIntentContractError("reply");
    const proposal=normalizeDatabaseRecordProposal(value.databaseRecordCommand);
    if(!proposal)throw new ZoeIntentContractError("reply");
    return {action:"clarify",pagePath:"none",provider:"",reply:"",databaseRecordProposal:proposal};
  }
  if(value.action==="provider_settings"){
    if(value.agentImageGenerationRequired===true)throw new ZoeIntentContractError("agent_image_requirement");
    return {action:"provider_settings",pagePath:"none",provider:value.provider,reply:""};
  }
  if(requirements.length){
    if(value.agentImageGenerationRequired===true&&(!agentImageGenerationAvailable||!creditMedia||!imageEnabled||!mediaEnabled))throw new ZoeIntentContractError("agent_image_requirement");
    return {action:"edit",pagePath:value.pagePath as ZoeIntentPagePath,...creation,provider:"",reply:"",connectorRequirements:requirements,...(value.agentImageGenerationRequired===true?{agentImageGenerationRequired:true as const}:{})};
  }
  if(value.action==="standalone_draft"){
    if(value.agentImageGenerationRequired===true)return {action:"clarify",pagePath:"none",provider:"",reply:"The private database draft cannot combine new image generation in the same operation. Would you like to prepare the application first?"};
    return {action:"standalone_draft",pagePath:"none",provider:"",reply:""};
  }
  if (value.agentImageGenerationRequired === true) {
    if (value.action !== "edit") throw new ZoeIntentContractError("agent_image_requirement");
    if (!agentImageGenerationAvailable || !creditMedia || !imageEnabled || !mediaEnabled)
      return {action:"clarify",pagePath:"none",provider:"",reply:"New image generation within the website is not currently available. No image or website change was made."};
    return {action:"edit",pagePath:value.pagePath as ZoeIntentPagePath,...creation,provider:"",reply:"",agentImageGenerationRequired:true};
  }
  if(value.action==="place_video"){
    const id=value.videoPlacementAssetId;
    if(value.videoPlacement!=="website"||!isZoeVideoPlacementUsage(value.videoPlacementUsage)||typeof id!=="string"||!/^asset_[a-f0-9]{32}$/.test(id)||!videoReferences.includes(id))return {action:"clarify",pagePath:"none",provider:"",reply:"Which saved video should I place, and how should it be displayed? No website change was made."};
    return {action:"place_video",pagePath:"none",provider:"",reply:"",placementAssetId:id,placementUsage:value.videoPlacementUsage};
  }
  if (value.action === "generate_video" && videoEnabled) {
    if (value.videoPlacement === "website") return {action:"clarify",pagePath:"none",provider:"",reply:"Generating and placing a new video in one request is not enabled yet. Would you like me to generate the video privately in chat instead? No source was changed."};
    if (value.videoPlacement !== "none" || typeof value.videoPrompt !== "string" || !value.videoPrompt.trim() || value.videoPrompt.length > 4000 ||
        (value.videoAspectRatio!=="16:9" && value.videoAspectRatio!=="9:16") ||
        (value.videoDurationSeconds!==5 && value.videoDurationSeconds!==10) || typeof value.videoReferenceAssetId!=="string") throw new ZoeIntentContractError("video_fields");
    if(creditMedia && value.videoResolution!=="360p" && value.videoResolution!=="720p")throw new ZoeIntentContractError("video_resolution");
    const reference=value.videoReferenceAssetId;
    if (reference && (!/^asset_[a-f0-9]{32}$/.test(reference)||!referenceIds.includes(reference)))
      return {action:"clarify",pagePath:"none",provider:"",reply:"Which saved image should I use for the video? No video was generated."};
    return {action:"generate_video",pagePath:"none",provider:"",reply:"",video:{prompt:value.videoPrompt.trim(),aspectRatio:value.videoAspectRatio,durationSeconds:value.videoDurationSeconds,...(creditMedia?{resolution:value.videoResolution as "360p"|"720p"}:{}),...(reference?{referenceAssetId:reference}:{})}};
  }
  if (value.action === "generate_image" || value.action === "edit_image" || value.action === "place_image") {
    const reference=value.imageReferenceAssetId;
    const placement=value.imagePlacement;
    // Missing placement defaults to standalone for the earlier pilot parser.
    if (placement !== undefined && placement !== "none" && placement !== "website") throw new ZoeIntentContractError("image_placement");
    if (creditMedia && placement === "website" && value.action !== "place_image")return {action:"clarify",pagePath:"none",provider:"",reply:"Image generation combined with website placement is not enabled in this credit-funded test yet. Would you like a private image instead? No image was generated or website changed."};
    if (value.action !== "generate_image" && (typeof reference !== "string" ||
        !/^asset_[a-f0-9]{32}$/.test(reference) || !referenceIds.includes(reference)))
      return {action:"clarify",pagePath:"none",provider:"",reply:"Which recently generated image should I use? No image or website change was made."};
    if (value.action === "generate_image" && reference !== undefined && reference !== "") throw new ZoeIntentContractError("image_reference");
    if (value.action === "place_image") {
      if(placement !== "website")throw new ZoeIntentContractError("image_placement");
      if(imageReferencePlacementEnabled){
        if(!isZoeImagePlacementUsage(value.imagePlacementUsage))return {action:"clarify",pagePath:"none",provider:"",reply:"Should the selected image be used as a card or a larger hero image? No website change was made."};
        return {action:"place_image",pagePath:"none",provider:"",reply:"",placementAssetId:reference as string,placementUsage:value.imagePlacementUsage};
      }
      return {action:"place_image",pagePath:"none",provider:"",reply:"",placementAssetId:reference as string};
    }
    if (typeof value.imagePrompt !== "string" || !value.imagePrompt.trim() || value.imagePrompt.length > 4000 ||
        !["1:1", "3:2", "2:3"].includes(value.imageAspectRatio as string) ||
        !["opaque", "transparent"].includes(value.imageBackground as string)) throw new ZoeIntentContractError("image_fields");
    return {action:value.action,pagePath:"none",provider:"",reply:"",...(placement==="website"?{imagePlacement:"website" as const}:{}),image:{
      prompt:value.imagePrompt.trim(),aspectRatio:value.imageAspectRatio as ZoeImageIntent["aspectRatio"],
      background:value.imageBackground as ZoeImageIntent["background"],
      ...(value.action==="edit_image"?{referenceAssetId:reference as string}:{})}};
  }
  return { action: value.action as ZoeIntentAction, pagePath: value.pagePath as ZoeIntentPagePath,...creation,
    provider: value.provider, reply: value.action === "clarify" ? value.reply : "", ...(choices.length?{clarificationChoices:choices}:{}), ...(value.action==="answer"&&value.publicResearch===true?{publicResearch:true as const}:{}) };
}

export function zoeSemanticIntentSchema(mediaEnabled = false, videoEnabled = false, videoPlacementEnabled = false, imageReferencePlacementEnabled = false, imageEnabled = mediaEnabled, creditMedia = false, agentImageGenerationAvailable = false, standaloneDraftAvailable = false, projectFilesAvailable = false, databaseProposalAvailable = false, tanstackPages = false) {
  return {
    type: "object", additionalProperties: false,
    required: ["action", "pagePath", "provider", "reply", "runtimeSupport", "conversationMode", "clarificationChoices", "connectorRequirements", "publicResearch", ...(tanstackPages?["createPage"]:[]), ...(databaseProposalAvailable?["databaseRecordCommand","databaseRecordQuery"]:[]), ...(agentImageGenerationAvailable ? ["agentImageGenerationRequired"] : []), ...(mediaEnabled ? ["imagePrompt","imageAspectRatio","imageBackground","imageReferenceAssetId","imagePlacement"] : []), ...(videoEnabled ? ["videoPrompt","videoAspectRatio","videoDurationSeconds","videoReferenceAssetId",...(creditMedia?["videoResolution"]:[])] : []),...((videoEnabled||videoPlacementEnabled)?["videoPlacement"]:[]),...(videoPlacementEnabled?["videoPlacementAssetId","videoPlacementUsage"]:[]),...(mediaEnabled&&imageReferencePlacementEnabled?["imagePlacementUsage"]:[])],
    properties: {
      publicResearch:{type:"boolean"},
      ...(databaseProposalAvailable?{databaseRecordCommand:{type:"string",maxLength:2400},databaseRecordQuery:{type:"string",maxLength:2000}}:{}),
      ...(agentImageGenerationAvailable ? {agentImageGenerationRequired:{type:"boolean"}} : {}),
      connectorRequirements:{type:"array",maxItems:8,items:{type:"object",additionalProperties:false,required:["connectorId","capabilities","resourceHint"],properties:{connectorId:{type:"string"},capabilities:{type:"array",items:{type:"string"},maxItems:32},resourceHint:{type:["string","null"]}}}},
      action: { type: "string", enum: allowedIntentActions(imageEnabled && mediaEnabled,videoEnabled,videoPlacementEnabled,creditMedia,standaloneDraftAvailable,imageReferencePlacementEnabled,projectFilesAvailable) },
      pagePath: { type: "string", maxLength: tanstackPages ? MAX_TANSTACK_PUBLIC_PAGE_URL_LENGTH : 49 },
      ...(tanstackPages?{createPage:{type:"boolean"}}:{}),
      provider: { type: "string" },
      reply: { type: "string" },
      clarificationChoices:{type:"array",items:{type:"string",maxLength:160},maxItems:4},
      ...(mediaEnabled ? {imagePrompt:{type:"string",maxLength:4000},
        imageAspectRatio:{type:"string",enum:["1:1","3:2","2:3"]},
        imageBackground:{type:"string",enum:["opaque","transparent"]},
        imageReferenceAssetId:{type:"string",maxLength:38},imagePlacement:{type:"string",enum:["none","website"]}} : {}),
      ...(mediaEnabled&&imageReferencePlacementEnabled?{imagePlacementUsage:{type:"string",enum:["none","image-card","image-hero"]}}:{}),
      ...(videoEnabled ? {videoPrompt:{type:"string",maxLength:4000},videoAspectRatio:{type:"string",enum:["16:9","9:16"]},
        videoDurationSeconds:{type:"integer",enum:[5,10]},...(creditMedia?{videoResolution:{type:"string",enum:["360p","720p"]}}:{}),videoReferenceAssetId:{type:"string",maxLength:38}} : {}),
      ...((videoEnabled||videoPlacementEnabled)?{videoPlacement:{type:"string",enum:["none","website"]}}:{}),
      ...(videoPlacementEnabled?{videoPlacementAssetId:{type:"string",maxLength:38},videoPlacementUsage:{type:"string",enum:["none","video-inline","video-background"]}}:{}),
      runtimeSupport: {type: "string", enum: [...ZOE_RUNTIME_SUPPORT]},
      conversationMode: {type: "string", enum: [...ZOE_CONVERSATION_MODES]},
    },
  };
}
