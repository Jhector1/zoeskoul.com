import {privateMediaPath} from "../../components/builder/projectMediaClient";
import {ZOE_DOCUMENT_MIME,type ZoeDocumentFormat} from "./zoeDocumentFormat";

export function readZoeChatGeneratedDocument(role:string,text:string,projectId:string){
  if(role!=="assistant")return null;
  const match=/^Generated document saved to project files\.\n\nAsset: (asset_[a-f0-9]{32})\nFile: ([a-z0-9][a-z0-9-]{0,63}\.(pdf|docx|zip))$/.exec(text);
  if(!match||match[0]!==text)return null;
  try{return {assetId:match[1]!,name:match[2]!,mimeType:ZOE_DOCUMENT_MIME[match[3] as ZoeDocumentFormat],previewPath:privateMediaPath(projectId,match[1]!)};}catch{return null;}
}
