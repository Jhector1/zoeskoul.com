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
  it("uses one native modal shell for previews, edits and the media picker",()=>{
    expect(popup).toContain('dialog.showModal()');
    expect(popup).toContain('if(!busy)onDismiss()');
    expect(manager).toContain('<ZoeProjectPopup open title={popupTitle}');
    expect(manager).toContain('<ZoeProjectPopup open={open} title="Project media"');
    expect(manager).not.toContain('window.confirm(');
  });
  it("opens full private media only on explicit selection and retains safe document downloads",()=>{
    expect(manager).toContain('asset.byteLength<=SMALL_PREVIEW_BYTES');
    expect(manager).toContain('src={fileDialog.asset.previewPath}');
    expect(manager).toContain('Download the original document to open it securely.');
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
    expect(manager).toContain('uploadPrivateProjectAsset(buildProjectId,file,controller.signal,fetch,parentId||undefined)');
    expect(manager).toContain('`${asset.previewPath}?download=1`');
    expect(manager).toContain('Existing application references and storage usage are preserved.');
    expect(manager).toContain('action:"deleteEmptyFolder",expected:confirmDialog.folder');
  });
});
