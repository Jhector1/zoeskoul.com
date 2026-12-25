/** Native preview lifecycle presentation; a pause does not prove any failure. */
export function isNativePreviewTerminal(state: string | undefined): boolean {
  return state === "paused" || state === "error";
}
export function nativePreviewProgress(input: Readonly<{state:string; delivered:boolean; hasRoot:boolean; retryReady:boolean; startupProgress?:number}>):number {
  if(isNativePreviewTerminal(input.state)||input.retryReady)return 0;
  if(input.state==="ready")return input.delivered?100:input.hasRoot?90:input.startupProgress??0;
  return input.startupProgress??0;
}
