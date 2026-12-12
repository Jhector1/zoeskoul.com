/** Project-scoped, same-tab preferences. Restoring a choice never dispatches
 * or resumes a paid request; each new submission still needs a user action. */
export type ZoeGenerationPreferences=Readonly<{autoContinue:boolean;autoApply:boolean}>;
type StoragePort=Pick<Storage,"getItem"|"setItem">;
function key(projectId:string){return `zoebuild:generation-preferences:v1:${projectId}`;}
export function readZoeGenerationPreferences(storage:StoragePort|null,projectId:string,defaultAutoApply:boolean):ZoeGenerationPreferences {
  const defaults={autoContinue:defaultAutoApply,autoApply:defaultAutoApply};
  if(!storage)return defaults;
  try{const value=JSON.parse(storage.getItem(key(projectId))??"null");
    return value?.version===1&&typeof value.autoContinue==="boolean"&&typeof value.autoApply==="boolean"?{autoContinue:value.autoContinue,autoApply:value.autoApply}:defaults;
  }catch{return defaults;}
}
export function writeZoeGenerationPreferences(storage:StoragePort|null,projectId:string,value:ZoeGenerationPreferences):boolean {
  try{if(!storage)return false;storage.setItem(key(projectId),JSON.stringify({version:1,...value}));return true;}catch{return false;}
}
