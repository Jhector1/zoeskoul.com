/** Serialization of validated identity fields only. Authorization and path
 * grammar enforcement still run at both the catalog and transport boundary. */
export function publicationKey(owner:string,project:string,version:number,artifact:string,object:string){
  return `published-artifacts/${owner}/${project}/${version}/${artifact}/${object}`
}
export function variantKey(owner:string,project:string,asset:string,source:string,profile:string){
  return `project-media-variants/${owner}/${project}/${asset}/${source}/${profile}`
}
