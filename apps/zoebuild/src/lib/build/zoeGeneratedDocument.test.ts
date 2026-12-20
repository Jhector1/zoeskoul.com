import {describe,it,expect} from "vitest";
import JSZip from "jszip";
import {renderZoeGeneratedDocument} from "./zoeGeneratedDocument";
import {generatedDocumentReceipt} from "./zoeGeneratedDocumentReceipt";
import {readZoeChatGeneratedDocument} from "./zoeChatGeneratedDocument";

describe("generated documents",()=>{
  const text="# Résumé\n\n## Experience\n- Jean & Marie";
  it("renders real PDF bytes without browser or external provider",async()=>{
    const f=await renderZoeGeneratedDocument("pdf",text);
    expect(f.originalFileName).toBe("resume.pdf");
    expect(Buffer.from(f.bytes).subarray(0,5).toString()).toBe("%PDF-");
    expect(Buffer.from(f.bytes).subarray(-30).toString()).toContain("%%EOF");
  });
  it("creates deterministic Word and ZIP artifacts without arbitrary paths",async()=>{
    const a=await renderZoeGeneratedDocument("docx",text);
    const b=await renderZoeGeneratedDocument("docx",text);
    expect(a.bytes).toEqual(b.bytes);
    const doc=await JSZip.loadAsync(a.bytes);
    expect(await doc.file("word/document.xml")!.async("string")).toContain("Jean &amp; Marie");
    const zip=await JSZip.loadAsync((await renderZoeGeneratedDocument("zip",text)).bytes);
    expect(Object.keys(zip.files)).toEqual(["resume.md"]);
    expect(await zip.file("resume.md")!.async("string")).toBe(text);
  });
  it("recognizes only exact assistant receipts and derives the owner endpoint",()=>{
    const receipt=generatedDocumentReceipt("asset_"+"a".repeat(32),"resume.pdf");
    expect(readZoeChatGeneratedDocument("assistant",receipt,"project123")?.previewPath).toBe("/api/build/projects/project123/media/asset_"+"a".repeat(32));
    expect(readZoeChatGeneratedDocument("user",receipt,"project123")).toBeNull();
    expect(readZoeChatGeneratedDocument("assistant",receipt+"\nhttps://evil.example","project123")).toBeNull();
    expect(()=>generatedDocumentReceipt("asset_"+"a".repeat(32),"../resume.pdf")).toThrow();
  });
});
