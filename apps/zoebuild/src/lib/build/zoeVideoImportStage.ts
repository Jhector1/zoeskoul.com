/** Durable server-owned import stages, safe for browser receipts. */
export const VIDEO_IMPORT_STAGES=["downloading","validating","saving","download_retry","save_retry","validation_blocked"] as const;
export type VideoImportStage=typeof VIDEO_IMPORT_STAGES[number];
export function isVideoImportStage(value:unknown):value is VideoImportStage {
  return typeof value==="string"&&(VIDEO_IMPORT_STAGES as readonly string[]).includes(value);
}
export function videoImportMessage(stage:VideoImportStage,state:"pending"|"uncertain"):string {
  if(state==="uncertain")return stage==="validation_blocked"?"Video generated, but media validation blocked the import. The existing generation is preserved. No automatic paid retry was sent.":"Video generated, but import could not finish. The existing generation is preserved. No automatic paid retry was sent.";
  switch(stage){
    case "downloading":return "Downloading generated video…";
    case "validating":return "Validating generated video…";
    case "saving":return "Saving generated video…";
    case "download_retry":return "Video generated. Waiting to retry retrieval…";
    case "save_retry":return "Video generated. Waiting to retry private storage…";
    case "validation_blocked":return "Video generated, but media validation blocked the import.";
  }
}
