/** Reconcile a repeated import only when the server verified the exact
 * owned asset, file path, MIME type and bytes at the current source head. */
export function seoImageImportDecision(baseVersion:number,currentVersion:number,exactAssetExists:boolean):"reuse"|"import"|"conflict"{
 if(!Number.isSafeInteger(baseVersion)||!Number.isSafeInteger(currentVersion)||baseVersion<1||currentVersion<baseVersion)return "conflict";
 if(exactAssetExists)return "reuse";
 return currentVersion===baseVersion?"import":"conflict";
}
