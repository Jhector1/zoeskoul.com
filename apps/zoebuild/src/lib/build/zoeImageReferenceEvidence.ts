import {recentZoeImageReferences} from "./zoeSemanticIntent";

/** Only metadata from the already owner-authorized private catalog is eligible.
 * Recent chat and source paths disambiguate; neither can authorize an asset. */
export function buildZoeImageReferenceEvidence(input: {
  projectId:string;
  conversation:readonly {role:string;text:string}[];
  sourcePaths:readonly string[];
  catalog:readonly {id:string;kind:string;origin:string;mimeType:string;width:number|null;height:number|null;altText:string|null}[];
}) {
  const recent=recentZoeImageReferences(input.conversation,input.projectId);
  const sourcePaths=new Set(input.sourcePaths);
  const seen=new Set<string>();
  const items=input.catalog.flatMap(asset=>{
    if(asset.kind!=="image" || !["generated","uploaded"].includes(asset.origin) || !["image/png","image/jpeg","image/webp"].includes(asset.mimeType) ||
       !/^asset_[a-f0-9]{32}$/.test(asset.id) || seen.has(asset.id))return [];
    seen.add(asset.id);
    const path=`public/images/${asset.id}.png`;
    return [{assetId:asset.id,origin:asset.origin,mimeType:asset.mimeType,width:asset.width,height:asset.height,
      altText:asset.altText?.slice(0,300)??null,
      recentConversation:recent.includes(asset.id),
      applicationPath:sourcePaths.has(path)?path:null}];
  });
  // The catalog is newest first. Keep that order within evidence classes.
  return items.sort((a,b)=>Number(b.recentConversation)-Number(a.recentConversation) ||
    Number(Boolean(b.applicationPath))-Number(Boolean(a.applicationPath))).slice(0,24);
}
