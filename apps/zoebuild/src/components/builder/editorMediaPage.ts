import {ZOEBUILD_MEDIA_LIMITS} from "@zoeskoul/build-application/project-file-types";
/** Window the already loaded metadata, not the selection. Never grow the DOM
 * or the active image decoder pool as additional inventory pages arrive. */
export function editorMediaPage<T>(items:readonly T[],requestedPage:number){
 const size=ZOEBUILD_MEDIA_LIMITS.editorMediaPageRows;
 const pages=Math.max(1,Math.ceil(items.length/size));
 const page=Math.max(0,Math.min(pages-1,Number.isSafeInteger(requestedPage)?requestedPage:0));
 return {items:items.slice(page*size,(page+1)*size),page,pages,total:items.length,start:items.length?page*size+1:0,end:Math.min(items.length,(page+1)*size)};
}
