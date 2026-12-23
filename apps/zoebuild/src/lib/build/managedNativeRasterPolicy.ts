/** Native raster admission is deliberately limited to the eligible private catalog lane. */
export function isManagedNativeRasterMime(mimeType:string):boolean {
  return mimeType === "image/jpeg" || mimeType === "image/webp" || mimeType === "image/avif";
}
export function canAdmitManagedNativeRaster(input:Readonly<{
  mimeType:string; scopedCatalog:boolean; managedHead:boolean;
  hasCatalogBinding:boolean; serverSelected:boolean; ordinarySourceImport?:boolean;
}>):boolean {
  return input.scopedCatalog && (input.managedHead || input.ordinarySourceImport === true) && !input.hasCatalogBinding &&
    !input.serverSelected && isManagedNativeRasterMime(input.mimeType);
}
