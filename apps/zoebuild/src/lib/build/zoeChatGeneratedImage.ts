import {privateMediaPath} from "../../components/builder/projectMediaClient";

// MEDIA3B already stores this exact receipt in version-scoped chat history.
// Interpret only the complete assistant receipt, never arbitrary Markdown URLs.
// This is a display hint, not authorization or evidence of provider billing.
// The existing private media endpoint remains the authority for the bytes.
export function readZoeChatGeneratedImage(role:string, message:string, projectId:string):
  {assetId:string;previewPath:string;displayText:string}|null {
  if(role!=="assistant")return null;
  const match=/^Generated image saved to project assets\.\n\nAsset: (asset_[a-f0-9]{32})\n\n(?:Open Code → Assets to view it\. Application source is unchanged; automatic placement is not connected yet\.|Application source is unchanged\.)$/.exec(message);
  if(!match || match[0]!==message)return null;
  try {
    return {assetId:match[1]!,previewPath:privateMediaPath(projectId,match[1]!),
      displayText:"Generated image saved to project assets.\n\nApplication source is unchanged."};
  }catch{return null;}
}
