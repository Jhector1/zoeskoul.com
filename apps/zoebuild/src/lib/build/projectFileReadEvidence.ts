import "server-only";
import {authorizeBuildMediaOwner,readPrivateBuildMedia,BUILD_MEDIA_LIMITS} from "@zoeskoul/build-application";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {createPrismaBuildMediaCatalog} from "./prismaBuildMediaCatalog";
import {createZoeBuildPrivateR2ObjectStore} from "./cloudflareR2MediaServer";
import {requirePrivateMediaReadBudget} from "./privateBuildMediaHttp";
import {readOwnedFileOrganization,type OrganizationScope} from "./projectFileOrganization";
import {resolveOwnedProjectFile} from "./projectFileSelection";
import {projectAssetDefaultName} from "./projectFileOrganizationContract";
import {readZoeComposerFileAttachments} from "./zoeComposerImageAttachments";
import {parseExplicitProjectFileRead} from "./zoeProjectFileCommandContract";
import {readOwnedMultipartPrefix} from "./ownedMultipartDelivery";
import {MediaHttpError} from "./privateMediaTransport";
import {decodeProjectTextEvidence,isReadableProjectText,PROJECT_FILE_TEXT_BUDGET,type ProjectFileReadEvidence} from "./projectFileTextEvidence";

import {extractProjectDocument,isExtractableProjectDocument,PROJECT_DOCUMENT_INPUT_BUDGET,PROJECT_DOCUMENT_COUNT_BUDGET} from "./projectDocumentExtraction";

/** Latest original owner prompt is the only selector. No IDs from extracted contents,
 * model tool calls, prior assistant messages or browser-supplied extracted text. */
export async function readProjectFileEvidence(scope:OrganizationScope,prompt:string,checkAuthority:()=>Promise<void>):Promise<{instruction:string;files:ProjectFileReadEvidence[]}|null>{
 const attachments=readZoeComposerFileAttachments("user",prompt),explicit=parseExplicitProjectFileRead(prompt);
 if(!attachments&&!explicit)return null;
 const bound=createPrismaBuildMediaCatalog();
 await checkAuthority();await authorizeBuildMediaOwner({actorUserId:scope.ownerId,buildProjectId:scope.buildProjectId,ownership:bound.ownership});
 await requirePrivateMediaReadBudget(scope.ownerId,scope.buildProjectId);
 const selected=explicit?await resolveOwnedProjectFile(prisma,scope,explicit.path):null;
 const refs=attachments?.references??(selected?[{assetId:selected.id}]:[]);
 const readContents=Boolean(explicit||attachments?.text);
 let budget=PROJECT_FILE_TEXT_BUDGET,documentBytes=PROJECT_DOCUMENT_INPUT_BUDGET,documents=PROJECT_DOCUMENT_COUNT_BUDGET;const files:ProjectFileReadEvidence[]=[];
 for(const ref of refs){
  await checkAuthority();
  const asset=await bound.catalog.find(scope,ref.assetId);
  const [organization]=await readOwnedFileOrganization(scope,[ref.assetId]);
  if(!asset||!organization||organization.trashedAt||asset.visibility!=="private"||("kind" in ref&&asset.kind!==ref.kind))throw new MediaHttpError(404,"BUILD_PROJECT_FILE_NOT_FOUND");
  if(selected&&(organization.folderId!==selected.folderId||organization.displayName!==selected.displayName))throw new MediaHttpError(409,"BUILD_PROJECT_FILE_CONFLICT");
  const base={name:organization.displayName??projectAssetDefaultName(asset),mimeType:asset.mimeType,byteLength:asset.byteLength};
  if(!readContents){files.push({...base,state:"not-requested"});continue;}
  const document=isExtractableProjectDocument(asset.mimeType);
  if(asset.kind!=="file"||(!document&&!isReadableProjectText(asset.mimeType))){files.push({...base,state:"retained-only"});continue;}
  if(!budget||(document&&(!documents||asset.byteLength>documentBytes))){files.push({...base,state:"budget-exhausted"});continue;}
  if(document){documents--;documentBytes-=asset.byteLength;}
  // A large original is retained and readable without allocating its full
  // size. Keep existing extraction/analysis budgets distinct from storage.
  let decoded:Awaited<ReturnType<typeof extractProjectDocument>>|ReturnType<typeof decodeProjectTextEvidence>;
  if(asset.byteLength>BUILD_MEDIA_LIMITS.imageBytes){
   if(document){files.push({...base,state:"budget-exhausted"});continue;}
   const prefix=await readOwnedMultipartPrefix(asset,budget);
   if(!prefix)throw new MediaHttpError(409,"BUILD_PROJECT_FILE_CONFLICT");
   await checkAuthority();
   decoded=decodeProjectTextEvidence(prefix,budget,asset.byteLength);
  }else{
   const retained=await readPrivateBuildMedia({actorUserId:scope.ownerId,buildProjectId:scope.buildProjectId,ownership:bound.ownership,assetId:asset.id,catalog:bound.catalog,store:createZoeBuildPrivateR2ObjectStore()},"file");
   if(!retained||retained.asset.sha256!==asset.sha256)throw new MediaHttpError(409,"BUILD_PROJECT_FILE_CONFLICT");
   await checkAuthority();
   decoded=document?await extractProjectDocument(retained.bytes,asset.mimeType,budget):decodeProjectTextEvidence(retained.bytes,budget);
  }
  await checkAuthority();
  const [after]=await readOwnedFileOrganization(scope,[asset.id]);
  if(!after||after.trashedAt||after.folderId!==organization.folderId||after.displayName!==organization.displayName)throw new MediaHttpError(409,"BUILD_PROJECT_FILE_CONFLICT");
  budget-=decoded.consumed;
  files.push(decoded.state==="text"?{...base,state:"text",text:decoded.text,truncated:decoded.truncated,...(document?{extraction:"document" as const}:{})}:{...base,state:decoded.state});
 }
 await checkAuthority();
 return {instruction:attachments?attachments.text||"List the retained attachments and ask what I want to do with them.":prompt,files};
}
