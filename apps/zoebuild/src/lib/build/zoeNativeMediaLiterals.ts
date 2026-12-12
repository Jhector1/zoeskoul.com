import {parseZoeMediaPreviewReference,ZOE_MEDIA_PREVIEW_NAMESPACE,type ZoeMediaPreviewReference} from "./zoeMediaPreviewReference";
/** Pure shared transform. Only exact recognized quoted literals are replaceable. */
export function rewriteZoeNativeMediaLiterals(content:string,resolve:(ref:ZoeMediaPreviewReference)=>string,invalid:()=>never):string {
  // Validate the original remainder separately: the resolver may legitimately
  // return a reserved reference when only enumerating source literals.
  const literal=/("|'|`)(\/?)(__zoebuild_media\/v1\/[A-Za-z0-9_./-]+)\1/g;
  if(content.replace(literal,"").includes(ZOE_MEDIA_PREVIEW_NAMESPACE))return invalid();
  return content.replace(literal,(_match:string,quote:string,root:string,value:string)=>{
    const ref=parseZoeMediaPreviewReference(value);if(!ref)return invalid();
    return quote+root+resolve(ref)+quote;
  });
}
