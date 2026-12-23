import {isProjectDisplayName,isProjectFolderName,projectFilePathParts as parts} from "./projectFileOrganizationContract";
export type ExplicitProjectFileCommand=Readonly<
 | {action:"createFolder"|"deleteEmptyFolder";path:string}
 | {action:"renameFolder";path:string;name:string}
 | {action:"renameAsset";path:string;name:string}
 | {action:"moveAsset";path:string;folder:string}
 | {action:"trashAsset"|"restoreAsset";path:string}
 | {action:"replaceImage"|"replaceVideo"|"replaceFile";path:string;replacementPath:string}>;
function folderPath(value:string,root=false){return root&&value==="/"||value.length<=1024&&parts(value).length<=32&&parts(value).every(isProjectFolderName);}
export const SOURCE_IMAGE_PATH_PREFIX="source:";
function replacementSourcePath(value:string){return value.startsWith(SOURCE_IMAGE_PATH_PREFIX)?value.slice(SOURCE_IMAGE_PATH_PREFIX.length).startsWith("public/")&&assetPath(value.slice(SOURCE_IMAGE_PATH_PREFIX.length)):assetPath(value);}
function assetPath(value:string){const segments=parts(value);return value.length<=1265&&segments.length<=33&&isProjectDisplayName(segments.at(-1))&&segments.slice(0,-1).every(isProjectFolderName);}
/** A complete, explicit instruction from the latest owner prompt, never a model tool call,
 * extracted document instruction, prior assistant suggestion or broad wildcard selection. */
export function parseExplicitProjectFileCommand(prompt:string):ExplicitProjectFileCommand|null{
 const text=prompt.trim().replace(/^please\s+/i,"").replace(/[.!]$/,"");
 let m=/^create folder "([^"\r\n]+)"$/i.exec(text);if(m&&folderPath(m[1]!))return {action:"createFolder",path:m[1]!};
 m=/^rename folder "([^"\r\n]+)" to "([^"\r\n]+)"$/i.exec(text);if(m&&folderPath(m[1]!)&&isProjectFolderName(m[2]))return {action:"renameFolder",path:m[1]!,name:m[2]};
 m=/^delete empty folder "([^"\r\n]+)"$/i.exec(text);if(m&&folderPath(m[1]!))return {action:"deleteEmptyFolder",path:m[1]!};
 m=/^replace file "([^"\r\n]+)" with (?:file )?"([^"\r\n]+)"$/i.exec(text);if(m&&replacementSourcePath(m[1]!)&&assetPath(m[2]!)&&m[1]!==m[2])return {action:"replaceFile",path:m[1]!,replacementPath:m[2]!};
 m=/^replace video "([^"\r\n]+)" with (?:video )?"([^"\r\n]+)"$/i.exec(text);if(m&&replacementSourcePath(m[1]!)&&assetPath(m[2]!)&&m[1]!==m[2])return {action:"replaceVideo",path:m[1]!,replacementPath:m[2]!};
 m=/^replace image "([^"\r\n]+)" with (?:image )?"([^"\r\n]+)"$/i.exec(text);if(m&&replacementSourcePath(m[1]!)&&assetPath(m[2]!)&&m[1]!==m[2])return {action:"replaceImage",path:m[1]!,replacementPath:m[2]!};
 m=/^rename file "([^"\r\n]+)" to "([^"\r\n]+)"$/i.exec(text);if(m&&assetPath(m[1]!)&&isProjectDisplayName(m[2]))return {action:"renameAsset",path:m[1]!,name:m[2]};
 m=/^move file "([^"\r\n]+)" (?:to|into) (?:folder )?"([^"\r\n]+)"$/i.exec(text);if(m&&assetPath(m[1]!)&&folderPath(m[2]!,true))return {action:"moveAsset",path:m[1]!,folder:m[2]!};
 m=/^(trash|delete|restore) file "([^"\r\n]+)"$/i.exec(text);if(m&&assetPath(m[2]!))return {action:m[1]!.toLowerCase()==="restore"?"restoreAsset":"trashAsset",path:m[2]!};
 return null;
}
export const projectFileCommandGuidance='For private stored files (not source files), read UTF-8 TXT, Markdown, CSV or JSON with Read file "Notes.txt" or Summarize file "Documents/Stock.csv". PDF, Office and ZIP files are retained but not extracted yet. Direct exact commands are supported: Create folder "Documents"; Rename file "old.pdf" to "new.pdf"; Move file "new.pdf" to folder "Documents"; Delete file "Documents/new.pdf" (reversible trash); Restore file "Documents/new.pdf"; Rename folder "Documents" to "Reports"; Delete empty folder "Reports"; Replace image "Images/hero.png" with "Images/new.png" (queues a verified replacement of an already linked image, not an immediate source change). For a saved application image use Replace image "source:public/images/hero.jpg" with "Images/new.jpg". For a saved MP4 use Replace video "source:public/media/intro.mp4" with "Videos/new.mp4" (same verified replacement workflow). For saved audio, WebM, fonts, GIF and ICO use Replace file "source:public/media/music.m4a" with "Audio/new.m4a"; the formats must match. Quote exact paths. A leading slash selects an exact root path. If the user asks for other file mutations, choose clarify and explain these supported commands or Manage → Files. Never substitute source edits, permanent deletion, or claim a mutation occurred.';

export function parseExplicitProjectFileRead(prompt:string):Readonly<{action:"read"|"summarize";path:string}>|null{
 const m=/^(read|summarize) file "([^"\r\n]+)"$/i.exec(prompt.trim().replace(/^please\s+/i,"").replace(/[.!]$/,""));
 return m&&assetPath(m[2]!)?{action:m[1]!.toLowerCase() as "read"|"summarize",path:m[2]!}:null;
}
