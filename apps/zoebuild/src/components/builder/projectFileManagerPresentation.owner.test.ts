import {readFileSync} from "node:fs";
import {resolve} from "node:path";
import {describe,expect,it} from "vitest";
const read=(name:string)=>readFileSync(resolve(__dirname,name),"utf8");
const manager=read("ProjectMediaLibrary.tsx");
const popup=read("ZoeProjectPopup.tsx");
const actions=read("ZoeFileAction.tsx");
const picker=read("ProjectFileFolderPicker.tsx");
const css=read("ProjectMediaLibrary.module.css");
describe("compact private project file manager",()=>{
  it("uses the existing shared tooltip and icons with accessible icon controls",()=>{
    expect(actions).toContain('@zoeskoul/learner-workspace/ui/Tooltip');
    expect(actions).toContain('@zoeskoul/learner-workspace/ide/fullide/icons');
    expect(actions).toContain('aria-label={label}');
    expect(manager).toContain('<ZoeFileDownload');
    expect(css).toContain('grid-template-columns:minmax(0,1fr) auto');
  });
  it("uses a conventional shared refresh glyph and a labeled folder creation button",()=>{
    expect(actions).toContain('refresh:"M20 12a8 8 0 1 0-2.34 5.66 M20 6v6h-6"');
    expect(actions).toContain('children?styles.labeledAction');
    expect(manager).toMatch(/<ZoeFileAction label="New folder" icon="newFolder"[^\n]*>New folder<\/ZoeFileAction>/);
    expect(manager).toContain('label="Refresh files" icon="refresh"');
    expect(manager.match(/>New folder<\/ZoeFileAction>/g)).toHaveLength(1);
    expect(manager).not.toContain('Choose where to create the folder.');
    expect(manager).toContain('setFileDialog({type:"newFolder",name:""})');
    expect(manager).not.toContain('openApplicationDialog');
    const settings=read('../../app/[locale]/projects/[buildProjectId]/SiteSettingsWorkspacePanel.tsx');
    expect(settings).toContain('<NativeStoragePanel projectId={props.project.buildProjectId}');
    expect(read('../../app/[locale]/billing/NativeStoragePanel.tsx')).toContain('label="Refresh storage" icon="refresh"');
    expect(css).toContain('.toolbar {display:flex;align-items:center;gap:8px;flex-wrap:wrap;}');
  });
  it("uses one native modal shell for previews, edits and the media picker",()=>{
    expect(popup).toContain('dialog.showModal()');
    expect(popup).toContain('if(!busy)onDismiss()');
    expect(manager).toContain('<ZoeProjectPopup open title={popupTitle}');
    expect(manager).toContain('<ZoeProjectPopup open={open} title="Project media"');
    expect(manager).not.toContain('window.confirm(');
  });
  it("uses bounded derivatives for gallery images, retaining authorized original preview and downloads",()=>{
    expect(manager).not.toContain('SMALL_PREVIEW_BYTES');
    expect(manager).toContain('src={asset.thumbnailPath??editorThumbnailPath(buildProjectId,{assetId:asset.id})}');
    expect(manager).not.toContain('src={`data:${binary.mimeType};base64,${binary.data}`}');
    expect(manager).not.toContain('?thumbnail=1');
    expect(manager).not.toContain('asset.byteLength<=SMALL_PREVIEW_BYTES');
    const chat=read('../../app/[locale]/projects/[buildProjectId]/ZoeChatGeneratedImage.tsx');
    expect(chat).toContain('src={previewPath}');
    expect(css).toContain('.fileThumb {width:34px;height:34px;');
    expect(css).toContain('.smallThumbnail {display:block;width:100%;height:100%;object-fit:contain;}');
    expect(manager).toContain('<ProjectImageThumbnail asset={asset} buildProjectId={buildProjectId} compact/>');
    expect(manager).toContain('<ProjectImageThumbnail asset={asset} buildProjectId={buildProjectId}/>');
    const thumbnail=read('EditorMediaThumbnail.tsx');
    expect(thumbnail).toContain('IntersectionObserver');
    expect(thumbnail).toContain('subscribeEditorThumbnail');
    expect(read('editorMediaThumbnailRequest.ts')).toContain('thumbnailOutputBytes');
    expect(thumbnail).toContain('URL.revokeObjectURL');
    const viewer=read("ProjectImageViewer.tsx");
    expect(manager).toContain('<ProjectImageViewer open title={popupTitle} previewPath={fileDialog.asset.previewPath}');
    expect(chat).toContain('<ProjectImageViewer open={opened}');
    expect(chat).not.toContain('<dialog');
    expect(viewer).toContain('<ZoeProjectPopup open title={title}');
    expect(viewer).toContain('src={previewPath}');
    expect(manager).toContain('src={fileDialog.asset.previewPath}');
    expect(manager).toContain('<ProjectDocumentPreview key={fileDialog.asset.id} previewPath={fileDialog.asset.previewPath} mimeType={fileDialog.asset.mimeType}/>');
    const document=read("ProjectDocumentPreview.tsx");
    expect(document).toContain('if(!supported)return');
    expect(document).toContain('Download the original file to open it.');
    expect(document).toContain('fetch(previewPath+"/document-preview",{cache:"no-store",signal:controller.signal})');
    expect(document).toContain('src={previewPath+"/document-preview?page="+page}');
    expect(document).toContain('<article className={styles.documentText} aria-label="Document text">{preview.text}</article>');
    expect(document).not.toContain('<iframe');
    expect(document).not.toContain('dangerouslySetInnerHTML');
    expect(manager).toContain('onError={()=>setPreviewFailed(true)}');
    expect(manager).not.toContain('<iframe');
  });
  it("keeps move navigation independent and sends the original compare-and-swap identity",()=>{
    expect(picker).toContain('listProjectFolders(projectId,parentId,after,controller.signal)');
    expect(picker).toContain('request.current?.abort()');
    expect(picker).toContain('sourceFolderId===(parent||null)');
    expect(picker).toContain('onMove(parent||null)');
    expect(manager).toContain('expected:fileDialog.expected,next:{...fileDialog.expected,folderId}');
    expect(manager).toContain('changeProjectFileOrganization(buildProjectId,command,controller.signal)');
    expect(manager).toContain('if(fileDialog)setDialogError(message)');
  });
  it("continues using the existing uploader, download transport and explicit destructive confirmations",()=>{
    expect(manager).toContain('uploadPrivateProjectAsset(buildProjectId,file,controller.signal,fetch,parentId||undefined,setUploadProgress,inline&&multipartAvailable===true)');
    expect(manager).toContain('`${asset.previewPath}?download=1`');
    expect(manager).toContain('All active linked Code paths will be removed.');
    expect(manager).toContain('action:"deleteEmptyFolder",expected:confirmDialog.folder');
  });
});

it("does not advertise a generated-video duration limit for private files",()=>{
  expect(manager).not.toContain("MP4 up to 11 seconds");
  expect(manager).toContain("Files in Trash still use account storage.");
});

it("keeps completed original purge explicit, separate from trash and pending upload cancellation",()=>{
  expect(manager).toContain('setFileDialog({type:"purge",asset:selectedFile})');
  expect(manager).toContain('Permanently delete selected file');
  expect(manager).toContain('multipartAvailable&&selectedFile.origin==="uploaded"');
  expect(manager).toContain('purgeCompletedProjectOriginal(privateMediaPath(buildProjectId),asset.id,asset.trashedAt');
  expect(manager).toContain('Permanent deletion pending — storage retained');
  expect(manager).toContain('Only unused, verified multipart originals are eligible.');
});

it("moves dragged private assets using the existing owner-bound organization CAS",()=>{
 expect(manager).toContain('draggable={inline&&!trash&&!organizing&&!uploading&&!!asset.organization}');
 expect(manager).toContain('dragging.current={id:asset.id,expected:asset.organization}');
 expect(manager).toContain('onDrop={event=>drop(event,folder.id)}');
 expect(manager).toContain('expected:source.expected,next:{...source.expected,folderId}');
 expect(manager).not.toContain('dataTransfer.getData(');
});

it("moves organization actions into one compact selection toolbar, retaining hover and touch access",()=>{
 expect(manager).toContain('aria-label="File selection actions"');
 expect(manager).toContain('aria-label="Select all loaded files and folders"');
 expect(manager).toContain('Move selected files and folders to trash');
 expect(manager).toContain('action:"moveSelection",parentId:folderId??"",folders:fileDialog.folders');
 expect(manager).toContain('action:"trashSelection",folders:fileDialog.folders.map(({id,parentId,name})=>({id,parentId,name})),assets:fileDialog.assets.map(asset=>({assetId:asset.id,expected:asset.organization!}))');
 expect(manager).toContain('styles.hoverActions');
 expect(css).toContain('.selectableRow:focus-within .hoverActions');
 expect(css).toContain('grid-template-columns:20px minmax(0,1fr) auto');
 expect(css).toContain('@media (hover:hover) and (pointer:fine)');
});

it("keeps upload status in a compact corner and allows folder browsing while the upload is bound",()=>{
 expect(manager).toContain('className={styles.uploadToast}');
 expect(manager).toContain('createPortal(uploadToast,document.body)');
 expect(css).toContain('.uploadToast {position:fixed;');
 expect(manager).not.toContain('Verifying saved file on the server…');
 expect(manager).toContain('disabled={organizing||trash} onClick={()=>navigate');
 expect(manager).toContain('libraryAsset={replacementAsset.sourceLinkCount===0?replacementAsset:undefined}');
 const replacement=read("ProjectImageReplacementPopup.tsx");
 expect(replacement).toContain('const libraryOnly=Boolean(libraryAsset)');
 expect(replacement).not.toContain("Replace in application instead");
 expect(replacement).toContain('action:libraryAsset.kind==="image"?"replaceLibraryImage":"replaceLibraryAsset"');
 expect(replacement).toContain('Saved source and published websites are unchanged.');
});


it("refreshes the existing Files inventory from the authoritative observed source version",()=>{
 const shell=read('../../app/[locale]/projects/[buildProjectId]/ProjectBuilderShell.tsx');
 const settings=read('../../app/[locale]/projects/[buildProjectId]/SiteSettingsWorkspacePanel.tsx');
 expect(shell).toMatch(/<SiteSettingsWorkspacePanel[\s\S]*?sourceVersion=\{previewSourceVersion\}/);
 expect(settings).toContain('sourceVersion={props.sourceVersion}');
 expect(manager).toContain('[open,buildProjectId,load,loadFolders,sourceVersion]');
 expect(manager).toContain('[inline,loadFolders,sourceVersion]');
 expect(manager).toContain('if(requestEpoch.current!==epoch)return;');
 expect(manager).toContain('if(replace)setSourceFiles(page.sourceFiles)');
 expect(manager).toContain('sourceFiles.files.filter(file=>file.inline');
 expect(manager).toContain('asset.sourcePaths?.map');
 expect(manager).toContain('!parentId&&sourceFiles');
});

it("keeps private R2 folders separate from Code assets and retains both replacement entry points",()=>{
 expect(manager).not.toContain('Application folder');
 expect(manager).not.toContain('Saved application assets');
 expect(manager).not.toContain('onApplicationAssetMutation');
 expect(manager).toContain('libraryRows.items.map(asset=>');
 expect(manager).toContain('libraryAsset={replacementAsset.sourceLinkCount===0?replacementAsset:undefined}');
 const code=read('../../app/[locale]/projects/[buildProjectId]/BuildWorkspaceClient.tsx');
 expect(code).toContain('selection={replacementNode}');
 expect(manager).toContain('const selectedAssets=visible.filter(asset=>selectedIds.has(asset.id)&&!!asset.organization)');
});

it("shows a shared delayed preview loader and clears it on actual media events",()=>{
 const loading=read("ProjectPreviewLoading.tsx");
 const image=read("ProjectImageViewer.tsx");
 const document=read("ProjectDocumentPreview.tsx");
 const video=read('ProjectVideoPreview.tsx');
 const chatVideo=read('../../app/[locale]/projects/[buildProjectId]/ZoeChatGeneratedVideo.tsx');
 expect(loading).toContain('window.setTimeout(()=>setVisible(true),180)');
 expect(loading).toContain('window.clearTimeout(timer)');
 expect(loading).toContain('if(!pending)return null');
 expect(loading).toContain('role="status"');
 expect(image).toContain('pending={!loaded&&!failed}');
 expect(image).toContain('onLoad={()=>setLoaded(true)}');
 expect(manager).toContain('setPreviewLoading(true);setDialogError(null)');
 expect(manager).toContain('<ProjectVideoPreview className={styles.dialogImage}');
 expect(chatVideo).toContain('<ProjectVideoPreview src={path}');
 expect(document).toContain('pending={status==="loading"}');
 expect(document).toContain('pending label="Loading document…"');
 expect(video).toContain('pending={loading}');
 expect(video).toContain('onLoadedMetadata={ready}');
 expect(video).toContain('onWaiting={()=>setLoading(true)}');
 expect(video).toContain('onPlaying={ready}');
 expect(video).toContain('onError={()=>{setFailed(true);onFailure?.();}}');
 expect(css).toContain('@media (prefers-reduced-motion: no-preference)');
});
