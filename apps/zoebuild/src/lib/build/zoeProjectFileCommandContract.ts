import {isProjectTrashTimestamp,PROJECT_FILE_ORGANIZATION_SELECTION_LIMIT,isProjectDisplayName,isProjectFolderName,projectFilePathParts as parts} from "./projectFileOrganizationContract";
type ExplicitSelectionItem=Readonly<{kind:"file"|"folder";path:string}>;
export type ExplicitProjectFileCommand=Readonly<
 | {action:"moveSelection";items:readonly ExplicitSelectionItem[];folder:string}
 | {action:"trashSelection";items:readonly ExplicitSelectionItem[]}
 | {action:"restoreSelection";items:readonly ExplicitSelectionItem[]}
 | {action:"createFolder"|"deleteEmptyFolder";path:string}
 | {action:"renameFolder";path:string;name:string}
 | {action:"moveFolder";path:string;folder:string}
 | {action:"trashFolder"|"restoreFolder";path:string}
 | {action:"renameAsset";path:string;name:string}
 | {action:"moveAsset";path:string;folder:string}
 | {action:"trashAsset"|"restoreAsset";path:string}
 | {action:"purgeAsset";path:string;trashedAt:string}
 | {action:"replaceLibraryImage"|"replaceLibraryAsset";path:string;replacementPath:string}
 | {action:"replaceImage"|"replaceVideo"|"replaceFile";path:string;replacementPath:string}>;
function folderPath(value:string,root=false){return root&&value==="/"||value.length<=1024&&parts(value).length<=32&&parts(value).every(isProjectFolderName);}
export const SOURCE_IMAGE_PATH_PREFIX="source:";
function replacementSourcePath(value:string){return value.startsWith(SOURCE_IMAGE_PATH_PREFIX)?value.slice(SOURCE_IMAGE_PATH_PREFIX.length).startsWith("public/")&&assetPath(value.slice(SOURCE_IMAGE_PATH_PREFIX.length)):assetPath(value);}
function assetPath(value:string){const segments=parts(value);return value.length<=1265&&segments.length<=33&&isProjectDisplayName(segments.at(-1))&&segments.slice(0,-1).every(isProjectFolderName);}
/** Typed, quoted selections only; the canonical organization contract validates
 * resolved identities, sibling origins and destination rules in the transaction. */
function selectionItems(value:string):ExplicitSelectionItem[]|null{
 const items:ExplicitSelectionItem[]=[],seen=new Set<string>();
 const item=/(file|folder) "([^"\r\n]+)"/iy;
 let offset=0;
 while(offset<value.length){
  item.lastIndex=offset;const match=item.exec(value);if(!match)return null;
  const kind=match[1]!.toLowerCase() as ExplicitSelectionItem["kind"],path=match[2]!;
  if(!(kind==="file"?assetPath(path):folderPath(path))||items.length>=PROJECT_FILE_ORGANIZATION_SELECTION_LIMIT)return null;
  const key=JSON.stringify([kind,path]);if(seen.has(key))return null;seen.add(key);items.push({kind,path});
  offset=item.lastIndex;if(offset===value.length)return items;
  if(value.slice(offset,offset+2)!==", ")return null;offset+=2;
 }
 return null;
}
/** A complete, explicit instruction from the latest owner prompt, never a model tool call,
 * extracted document instruction, prior assistant suggestion or broad wildcard selection. */
export function parseExplicitProjectFileCommand(prompt:string):ExplicitProjectFileCommand|null{
 const text=prompt.trim().replace(/^please\s+/i,"").replace(/[.!]$/,"");
 let m=/^confirm permanent deletion of trashed file "([^"\r\n]+)" trashed at "([^"\r\n]+)"$/i.exec(text);
 if(m&&assetPath(m[1]!)&&isProjectTrashTimestamp(m[2]))return {action:"purgeAsset",path:m[1]!,trashedAt:m[2]};
 m=/^move selection (.+) (?:to|into) folder "([^"\r\n]+)"$/i.exec(text);
 if(m){const items=selectionItems(m[1]!);return items&&folderPath(m[2]!,true)?{action:"moveSelection",items,folder:m[2]!}:null;}
 m=/^(trash|restore) selection (.+)$/i.exec(text);
 if(m){const items=selectionItems(m[2]!);return items?{action:m[1]!.toLowerCase()==="restore"?"restoreSelection":"trashSelection",items}:null;}
 m=/^create folder "([^"\r\n]+)"$/i.exec(text);if(m&&folderPath(m[1]!))return {action:"createFolder",path:m[1]!};
 m=/^rename folder "([^"\r\n]+)" to "([^"\r\n]+)"$/i.exec(text);if(m&&folderPath(m[1]!)&&isProjectFolderName(m[2]))return {action:"renameFolder",path:m[1]!,name:m[2]};
 m=/^move folder "([^"\r\n]+)" (?:to|into) (?:folder )?"([^"\r\n]+)"$/i.exec(text);if(m&&folderPath(m[1]!)&&folderPath(m[2]!,true))return {action:"moveFolder",path:m[1]!,folder:m[2]!};
 m=/^(trash|delete|restore) folder "([^"\r\n]+)"$/i.exec(text);if(m&&folderPath(m[2]!))return {action:m[1]!.toLowerCase()==="restore"?"restoreFolder":"trashFolder",path:m[2]!};
 m=/^delete empty folder "([^"\r\n]+)"$/i.exec(text);if(m&&folderPath(m[1]!))return {action:"deleteEmptyFolder",path:m[1]!};
 m=/^replace library (image|file) "([^"\r\n]+)" with (?:image )?"([^"\r\n]+)"$/i.exec(text);if(m&&assetPath(m[2]!)&&assetPath(m[3]!)&&m[2]!==m[3]&&!m[2]!.startsWith(SOURCE_IMAGE_PATH_PREFIX)&&!m[3]!.startsWith(SOURCE_IMAGE_PATH_PREFIX))return {action:m[1]!.toLowerCase()==="image"?"replaceLibraryImage":"replaceLibraryAsset",path:m[2]!,replacementPath:m[3]!};
 m=/^replace file "([^"\r\n]+)" with (?:file )?"([^"\r\n]+)"$/i.exec(text);if(m&&replacementSourcePath(m[1]!)&&assetPath(m[2]!)&&m[1]!==m[2])return {action:"replaceFile",path:m[1]!,replacementPath:m[2]!};
 m=/^replace video "([^"\r\n]+)" with (?:video )?"([^"\r\n]+)"$/i.exec(text);if(m&&replacementSourcePath(m[1]!)&&assetPath(m[2]!)&&m[1]!==m[2])return {action:"replaceVideo",path:m[1]!,replacementPath:m[2]!};
 m=/^replace image "([^"\r\n]+)" with (?:image )?"([^"\r\n]+)"$/i.exec(text);if(m&&replacementSourcePath(m[1]!)&&assetPath(m[2]!)&&m[1]!==m[2])return {action:"replaceImage",path:m[1]!,replacementPath:m[2]!};
 m=/^rename file "([^"\r\n]+)" to "([^"\r\n]+)"$/i.exec(text);if(m&&assetPath(m[1]!)&&isProjectDisplayName(m[2]))return {action:"renameAsset",path:m[1]!,name:m[2]};
 m=/^move file "([^"\r\n]+)" (?:to|into) (?:folder )?"([^"\r\n]+)"$/i.exec(text);if(m&&assetPath(m[1]!)&&folderPath(m[2]!,true))return {action:"moveAsset",path:m[1]!,folder:m[2]!};
 m=/^(trash|delete|restore) file "([^"\r\n]+)"$/i.exec(text);if(m&&assetPath(m[2]!))return {action:m[1]!.toLowerCase()==="restore"?"restoreAsset":"trashAsset",path:m[2]!};
 return null;
}
export const projectFileCommandGuidance='For private stored files (not source files), read UTF-8 TXT, Markdown, CSV or JSON with Read file "Notes.txt" or Summarize file "Documents/Stock.csv". PDF, Office and ZIP files are retained but not extracted yet. Direct exact commands are supported: Create folder "Documents"; Rename file "old.pdf" to "new.pdf"; Move file "new.pdf" to folder "Documents"; Delete file "Documents/new.pdf" (reversible trash); Restore file "Documents/new.pdf"; Rename folder "Documents" to "Reports"; Delete empty folder "Reports"; Move folder "Documents/Reports" to folder "/"; Trash folder "Reports" (reversible, includes its contents); Restore folder "Reports" (restores its retained trash group); Replace library image "Images/old.png" with "Images/new.png" (replaces private images in the same folder without changing source); Replace library file "Notes.txt" with "New.txt" (same file format, same folder, no source change); Replace image "Images/hero.png" with "Images/new.png" (queues a verified replacement of an already linked image, not an immediate source change). For a saved application image use Replace image "source:public/images/hero.jpg" with "Images/new.jpg". For a saved MP4 use Replace video "source:public/media/intro.mp4" with "Videos/new.mp4" (same verified replacement workflow). For saved PDF, audio, WebM, fonts, GIF and ICO use Replace file "source:public/media/music.m4a" with "Audio/new.m4a"; the formats must match. For sibling batch operations use Move selection file "Documents/a.txt", folder "Documents/Reports" to folder "Archive" or Trash selection file "Documents/a.txt", folder "Documents/Reports" (reversible). Restore selection folder "Documents/Reports", file "Documents/a.txt" restores exact retained trash items together. Include each exact typed path; no wildcards. Quote exact paths. A leading slash selects an exact root path. If the user asks for other file mutations, choose clarify and explain these supported commands or Manage → Files. Permanent deletion requires Confirm permanent deletion of trashed file "Documents/old.pdf" trashed at "2026-01-01T00:00:00.000Z" with the exact Trash timestamp. Never infer confirmation, substitute source edits or claim a mutation occurred.';

export function parseExplicitProjectFileRead(prompt:string):Readonly<{action:"read"|"summarize";path:string}>|null{
 const m=/^(read|summarize) file "([^"\r\n]+)"$/i.exec(prompt.trim().replace(/^please\s+/i,"").replace(/[.!]$/,""));
 return m&&assetPath(m[2]!)?{action:m[1]!.toLowerCase() as "read"|"summarize",path:m[2]!}:null;
}
