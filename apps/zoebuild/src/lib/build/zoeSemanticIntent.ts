/** Server-owned semantic intent vocabulary. These values are routing hints, not permissions. */
export const ZOE_INTENT_ACTIONS = ["edit", "full_rebuild", "provider_settings", "answer", "clarify"] as const;
import {isZoeVideoPlacementUsage,isZoeImagePlacementUsage,type ZoeReferencePlacementUsage} from "./zoeVideoReferencePlacement";
import {readZoeChatGeneratedImage} from "./zoeChatGeneratedImage";
import {isZoeReactPageRoute} from "./zoeReactRouteEdits";
export const ZOE_INTENT_PAGE_PATHS = ["none", "about.html", "privacy.html", "terms.html", "contact.html", "faq.html"] as const;

export const ZOE_MEDIA_INTENT_ACTIONS = ["generate_image", "edit_image", "place_image", "generate_video"] as const;
export type ZoeIntentAction = (typeof ZOE_INTENT_ACTIONS)[number] | (typeof ZOE_MEDIA_INTENT_ACTIONS)[number] | "place_video";
export type ZoeImageIntent = Readonly<{prompt:string;aspectRatio:"1:1"|"3:2"|"2:3";background:"opaque"|"transparent";referenceAssetId?:string}>;
export type ZoeVideoIntent = Readonly<{prompt:string;aspectRatio:"16:9"|"9:16";durationSeconds:5|10;referenceAssetId?:string}>;
export type ZoeIntentPagePath = string;
export const ZOE_RUNTIME_SUPPORT = ["supported", "unsupported", "not-applicable"] as const;
export const ZOE_CONVERSATION_MODES = ["discuss", "act"] as const;
export type ZoeSemanticIntent = Readonly<{
  action: ZoeIntentAction;
  pagePath: ZoeIntentPagePath;
  provider: string;
  reply: string;
  image?: ZoeImageIntent;
  video?: ZoeVideoIntent;
  imagePlacement?: "website";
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

export function parseZoeSemanticIntent(input: unknown, mediaEnabled = false, referenceIds:readonly string[] = [], videoEnabled = false, videoPlacementEnabled = false, videoReferences:readonly string[] = [], imageReferencePlacementEnabled = false): ZoeSemanticIntent {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("BUILD_INTENT_INVALID");
  const value = input as Record<string, unknown>;
  if (!([...ZOE_INTENT_ACTIONS, ...(mediaEnabled ? ZOE_MEDIA_INTENT_ACTIONS : []),...(videoEnabled&&videoPlacementEnabled?["place_video"]:[])] as readonly unknown[]).includes(value.action) ||
      !(typeof value.pagePath === "string" && (ZOE_INTENT_PAGE_PATHS.includes(value.pagePath as typeof ZOE_INTENT_PAGE_PATHS[number]) || isZoeReactPageRoute(value.pagePath))) ||
      typeof value.provider !== "string" || value.provider.length > 120 ||
      typeof value.reply !== "string" || (value.action === "clarify" && value.reply.length > 2_000)) {
    throw new Error("BUILD_INTENT_INVALID");
  }
  // Classification is NOT a content-generation surface. The provider may
  // still include speculative answer text; discard it without a 503 or
  // returning unvalidated content to the browser.
  if (value.runtimeSupport !== undefined &&
      !ZOE_RUNTIME_SUPPORT.includes(value.runtimeSupport as typeof ZOE_RUNTIME_SUPPORT[number]))
    throw new Error("BUILD_INTENT_INVALID");
  // Independently model-led: not a local keyword matcher or untrusted client flag.
  // Missing or invalid phase fails closed before editing; live JSON schema requires it.
  if (!ZOE_CONVERSATION_MODES.includes(value.conversationMode as typeof ZOE_CONVERSATION_MODES[number]))
    throw new Error("BUILD_INTENT_INVALID");
  if (value.action !== "edit" && value.pagePath !== "none") throw new Error("BUILD_INTENT_INVALID");
  if (value.action !== "provider_settings" && value.provider !== "") throw new Error("BUILD_INTENT_INVALID");
  // Semantic model output is not authority to silently translate an explicitly
  // requested unsupported runtime into a React/Vite edit. The separate answer
  // route explains the incompatibility; no edit generation is dispatched.
  if ((value.runtimeSupport === "unsupported" &&
       (value.action === "edit" || value.action === "full_rebuild" || value.action === "generate_image" || value.action === "edit_image" || value.action === "place_image" || value.action === "generate_video" || value.action === "place_video")) ||
      (value.conversationMode === "discuss" &&
       (value.action === "edit" || value.action === "full_rebuild" || value.action === "provider_settings" ||
        value.action === "generate_image" || value.action === "edit_image" || value.action === "place_image" || value.action === "generate_video" || value.action === "place_video"))) {
    // A conversation or hypothetical request cannot authorize source inspection,
    // full regeneration or provider navigation even if action disagrees.
    return {action: "answer", pagePath: "none", provider: "", reply: ""};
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
        (value.videoDurationSeconds!==5 && value.videoDurationSeconds!==10) || typeof value.videoReferenceAssetId!=="string") throw Error("BUILD_INTENT_INVALID");
    const reference=value.videoReferenceAssetId;
    if (reference && (!/^asset_[a-f0-9]{32}$/.test(reference)||!referenceIds.includes(reference)))
      return {action:"clarify",pagePath:"none",provider:"",reply:"Which saved image should I use for the video? No video was generated."};
    return {action:"generate_video",pagePath:"none",provider:"",reply:"",video:{prompt:value.videoPrompt.trim(),aspectRatio:value.videoAspectRatio,durationSeconds:value.videoDurationSeconds,...(reference?{referenceAssetId:reference}:{})}};
  }
  if (value.action === "generate_image" || value.action === "edit_image" || value.action === "place_image") {
    const reference=value.imageReferenceAssetId;
    const placement=value.imagePlacement;
    // Missing placement defaults to standalone for the earlier pilot parser.
    if (placement !== undefined && placement !== "none" && placement !== "website") throw Error("BUILD_INTENT_INVALID");
    if (value.action !== "generate_image" && (typeof reference !== "string" ||
        !/^asset_[a-f0-9]{32}$/.test(reference) || !referenceIds.includes(reference)))
      return {action:"clarify",pagePath:"none",provider:"",reply:"Which recently generated image should I use? No image or website change was made."};
    if (value.action === "generate_image" && reference !== undefined && reference !== "") throw Error("BUILD_INTENT_INVALID");
    if (value.action === "place_image") {
      if(placement !== "website")throw Error("BUILD_INTENT_INVALID");
      if(imageReferencePlacementEnabled){
        if(!isZoeImagePlacementUsage(value.imagePlacementUsage))return {action:"clarify",pagePath:"none",provider:"",reply:"Should the selected image be used as a card or a larger hero image? No website change was made."};
        return {action:"place_image",pagePath:"none",provider:"",reply:"",placementAssetId:reference as string,placementUsage:value.imagePlacementUsage};
      }
      return {action:"place_image",pagePath:"none",provider:"",reply:"",placementAssetId:reference as string};
    }
    if (typeof value.imagePrompt !== "string" || !value.imagePrompt.trim() || value.imagePrompt.length > 4000 ||
        !["1:1", "3:2", "2:3"].includes(value.imageAspectRatio as string) ||
        !["opaque", "transparent"].includes(value.imageBackground as string)) throw Error("BUILD_INTENT_INVALID");
    return {action:value.action,pagePath:"none",provider:"",reply:"",...(placement==="website"?{imagePlacement:"website" as const}:{}),image:{
      prompt:value.imagePrompt.trim(),aspectRatio:value.imageAspectRatio as ZoeImageIntent["aspectRatio"],
      background:value.imageBackground as ZoeImageIntent["background"],
      ...(value.action==="edit_image"?{referenceAssetId:reference as string}:{})}};
  }
  return { action: value.action as ZoeIntentAction, pagePath: value.pagePath as ZoeIntentPagePath,
    provider: value.provider, reply: value.action === "clarify" ? value.reply : "" };
}

export function zoeSemanticIntentSchema(mediaEnabled = false, videoEnabled = false, videoPlacementEnabled = false, imageReferencePlacementEnabled = false) {
  return {
    type: "object", additionalProperties: false,
    required: ["action", "pagePath", "provider", "reply", "runtimeSupport", "conversationMode", ...(mediaEnabled ? ["imagePrompt","imageAspectRatio","imageBackground","imageReferenceAssetId","imagePlacement"] : []), ...(videoEnabled ? ["videoPrompt","videoAspectRatio","videoDurationSeconds","videoReferenceAssetId","videoPlacement"] : []),...(videoEnabled&&videoPlacementEnabled?["videoPlacementAssetId","videoPlacementUsage"]:[]),...(mediaEnabled&&imageReferencePlacementEnabled?["imagePlacementUsage"]:[])],
    properties: {
      action: { type: "string", enum: [...ZOE_INTENT_ACTIONS, ...(mediaEnabled ? ZOE_MEDIA_INTENT_ACTIONS : []),...(videoEnabled&&videoPlacementEnabled?["place_video"]:[])] },
      pagePath: { type: "string", maxLength: 49 },
      provider: { type: "string" },
      reply: { type: "string" },
      ...(mediaEnabled ? {imagePrompt:{type:"string",maxLength:4000},
        imageAspectRatio:{type:"string",enum:["1:1","3:2","2:3"]},
        imageBackground:{type:"string",enum:["opaque","transparent"]},
        imageReferenceAssetId:{type:"string",maxLength:38},imagePlacement:{type:"string",enum:["none","website"]}} : {}),
      ...(mediaEnabled&&imageReferencePlacementEnabled?{imagePlacementUsage:{type:"string",enum:["none","image-card","image-hero"]}}:{}),
      ...(videoEnabled ? {videoPrompt:{type:"string",maxLength:4000},videoAspectRatio:{type:"string",enum:["16:9","9:16"]},
        videoDurationSeconds:{type:"integer",enum:[5,10]},videoReferenceAssetId:{type:"string",maxLength:38},videoPlacement:{type:"string",enum:["none","website"]}} : {}),
      ...(videoEnabled&&videoPlacementEnabled?{videoPlacementAssetId:{type:"string",maxLength:38},videoPlacementUsage:{type:"string",enum:["none","video-inline","video-background"]}}:{}),
      runtimeSupport: {type: "string", enum: [...ZOE_RUNTIME_SUPPORT]},
      conversationMode: {type: "string", enum: [...ZOE_CONVERSATION_MODES]},
    },
  };
}
