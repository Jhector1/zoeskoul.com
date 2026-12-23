import type {SourceArchiveSelection} from "./savedSourceArchive";
/** A regular browser download streams directly to disk, without JS Blob copies. */
export function requestSavedSourceDownload(projectId:string,sourceVersion:number,selection:SourceArchiveSelection):void{
 if(!Number.isSafeInteger(sourceVersion)||sourceVersion<1)throw Error("Save the project before downloading.");
 const form=document.createElement("form");form.method="POST";form.action=`/api/build/projects/${encodeURIComponent(projectId)}/media/source/archive`;form.target="_blank";form.rel="noopener";form.style.display="none";
 const field=document.createElement("input");field.type="hidden";field.name="selection";field.value=JSON.stringify({sourceVersion,selection});form.append(field);document.body.append(form);try{form.submit();}finally{form.remove();}
}
