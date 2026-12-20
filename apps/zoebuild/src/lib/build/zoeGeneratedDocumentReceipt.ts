export function generatedDocumentReceipt(assetId:string,name:string){
  if(!/^asset_[a-f0-9]{32}$/.test(assetId)||!/^[a-z0-9][a-z0-9-]{0,63}\.(pdf|docx|zip)$/.test(name))throw Error("BUILD_DOCUMENT_RECEIPT_INVALID");
  return `Generated document saved to project files.\n\nAsset: ${assetId}\nFile: ${name}`;
}
