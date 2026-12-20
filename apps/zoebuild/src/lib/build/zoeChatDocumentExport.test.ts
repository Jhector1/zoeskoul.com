import {describe,expect,it} from "vitest";
import JSZip from "jszip";
import {createZoeWordDocument,zoeDocumentBlocks,zoeDocumentFilename} from "./zoeChatDocumentExport";
import {requestedZoeDocumentFormat} from "./zoeDocumentFormat";

describe("completed chat document export",()=>{
  it("formats titles, headings, paragraphs, bullets and code",()=>{
    expect(zoeDocumentBlocks("# Résumé\n\n## Skills\n- **React**\n\nText\ncontinues.\n\n```js\na < b\n```")).toEqual([
      {kind:"title",text:"Résumé"},{kind:"heading",text:"Skills"},{kind:"bullet",text:"React"},
      {kind:"paragraph",text:"Text continues."},{kind:"code",text:"a < b"},
    ]);
  });
  it("produces a genuine OOXML package with escaped, multilingual content",async()=>{
    const blocks=zoeDocumentBlocks("# Résumé\n\nJean & Marie <example> — bonjour, bonjou.");
    const zip=await JSZip.loadAsync(await createZoeWordDocument(blocks));
    for(const part of ["[Content_Types].xml","_rels/.rels","word/document.xml","word/styles.xml","word/_rels/document.xml.rels"])expect(zip.file(part)).not.toBeNull();
    const xml=await zip.file("word/document.xml")!.async("string");
    expect(xml).toContain("Jean &amp; Marie &lt;example&gt; — bonjour, bonjou.");
    expect(xml).toContain("Résumé");expect(xml).not.toContain("<example>");
    expect(zoeDocumentFilename(blocks)).toBe("resume");
  });
  it("limits exports and avoids invalid XML control characters",()=>{
    expect(()=>zoeDocumentBlocks(" ")).toThrow();
    expect(()=>zoeDocumentBlocks("a".repeat(128*1024+1))).toThrow();
    expect(zoeDocumentBlocks("A\u0000B")[0].text).toBe("AB");
  });
  it("offers a direct action for document prompts, not website feature requests",()=>{
    expect(requestedZoeDocumentFormat("Create a PDF resume")).toBe("pdf");
    expect(requestedZoeDocumentFormat("Write a Word document for me")).toBe("docx");
    expect(requestedZoeDocumentFormat("Create a PDF export button in my app")).toBeNull();
    expect(requestedZoeDocumentFormat("What is PDF?")).toBeNull();
    expect(requestedZoeDocumentFormat("Create a resume")).toBe("docx");
    expect(requestedZoeDocumentFormat("Create a one page resume for a job application")).toBe("docx");
    expect(requestedZoeDocumentFormat("Créer un résumé en PDF")).toBe("pdf");
    expect(requestedZoeDocumentFormat("Generate a ZIP containing a report")).toBe("zip");
    expect(requestedZoeDocumentFormat("Export my project files as ZIP")).toBeNull();
    expect(requestedZoeDocumentFormat("Download my saved PDF")).toBeNull();
  });
});
