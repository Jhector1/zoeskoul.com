/** Native raster admission is deliberately limited to the existing local catalog lane. */
export function isManagedNativeRasterMime(mimeType:string):boolean {
  return mimeType === "image/jpeg" || mimeType === "image/webp";
}
export function canAdmitManagedNativeRaster(input:Readonly<{
  mimeType:string; scopedCatalog:boolean; managedHead:boolean;
  hasCatalogBinding:boolean; serverSelected:boolean;
}>):boolean {
  return input.scopedCatalog && input.managedHead && !input.hasCatalogBinding &&
    !input.serverSelected && isManagedNativeRasterMime(input.mimeType);
}
