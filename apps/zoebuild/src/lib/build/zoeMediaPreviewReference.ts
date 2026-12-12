/** Stable, versioned source reference. Never contains a host, grant, R2 key or credential. */
export const ZOE_MEDIA_PREVIEW_NAMESPACE="__zoebuild_media";
const extensions={
  "image-thumb-v1":"webp","image-card-v1":"webp","image-hero-v1":"webp",
  "video-desktop-v1":"mp4","video-mobile-v1":"mp4","video-background-mobile-v1":"mp4",
  "video-poster-v1":"jpg",
} as const;
export type ZoeMediaPreviewProfile=keyof typeof extensions;
export type ZoeMediaPreviewReference=Readonly<{assetId:string;profileId:ZoeMediaPreviewProfile;sha256:string;path:string}>;
/** Canonical public path for a verified immutable variant (no private object key). */
export function nativePlacementRelativePath(ref:ZoeMediaPreviewReference):string {
  const ext=ref.path.split(".").at(-1);
  return `${ext==="mp4"?"videos":"images"}/${ref.assetId}-${ref.profileId}-${ref.sha256.slice(0,12)}.${ext}`;
}
export function isZoeMediaPreviewPath(path:string):boolean {
  return path===ZOE_MEDIA_PREVIEW_NAMESPACE||path.startsWith(ZOE_MEDIA_PREVIEW_NAMESPACE+"/");
}
export function parseZoeMediaPreviewReference(path:string):ZoeMediaPreviewReference|null {
  const match=/^__zoebuild_media\/v1\/(asset_[a-f0-9]{32})\/([a-z0-9-]{1,64})\/([a-f0-9]{64})\.(webp|mp4|jpg)$/.exec(path);
  if(!match||match[0]!==path||!Object.hasOwn(extensions,match[2]!)||extensions[match[2] as ZoeMediaPreviewProfile]!==match[4])return null;
  return {assetId:match[1]!,profileId:match[2] as ZoeMediaPreviewProfile,sha256:match[3]!,path};
}
function sourceTexts(workspace:unknown):string[] {
  if(!workspace||typeof workspace!=="object"||!("nodes" in workspace)||!Array.isArray(workspace.nodes))return [];
  return workspace.nodes.flatMap((node:unknown)=>{
    if(!node||typeof node!=="object")return [];
    const n=node as Record<string,unknown>;
    return n.kind==="file"&&!n.binary&&typeof n.content==="string"?[n.content]:[];
  });
}
/** A source literal may be root-relative (publicAssetUrl) or relative (BASE_URL).
 * The catalog reference itself is always the same canonical relative identity. */
export function hasExactZoeMediaSourceLiteral(content:string,path:string):boolean {
  return ["\"","'","`"].some(q=>content.includes(q+path+q)||content.includes(q+"/"+path+q));
}
/** Explicit exact quoted reference in committed text source; a catalog ID alone grants nothing. */
export function hasSavedZoeMediaPreviewReference(workspace:unknown,ref:ZoeMediaPreviewReference):boolean {
  return sourceTexts(workspace).some(content=>hasExactZoeMediaSourceLiteral(content,ref.path));
}
/** Preview references cannot be published until deployment asset mapping exists. */
export function hasUnpublishedZoeMediaReferences(workspace:unknown):boolean {
  return sourceTexts(workspace).some(content=>content.includes(ZOE_MEDIA_PREVIEW_NAMESPACE));
}
