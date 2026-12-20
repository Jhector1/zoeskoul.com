import "server-only";
import {existsSync} from "node:fs";
import {createZoeWordDocument,zoeDocumentBlocks,zoeDocumentFilename,type ZoeDocumentBlock} from "./zoeChatDocumentExport";
import {ZOE_DOCUMENT_MIME,type ZoeDocumentFormat} from "./zoeDocumentFormat";

async function renderPdf(blocks:readonly ZoeDocumentBlock[]):Promise<Uint8Array>{
  const {default:PDFDocument}=await import("pdfkit");
  const fontRoot="/usr/share/fonts/truetype/dejavu";
  const unicode=existsSync(fontRoot+"/DejaVuSans.ttf")&&existsSync(fontRoot+"/DejaVuSans-Bold.ttf");
  if(!unicode&&blocks.some(block=>/[^\u0000-\u00ff\u2010-\u201f\u2022\u2026\u20ac]/u.test(block.text)))throw Error("BUILD_DOCUMENT_FONT_UNAVAILABLE");
  const doc=new PDFDocument({size:"LETTER",margin:54,info:{Title:zoeDocumentFilename(blocks),Creator:"ZoeBuild",CreationDate:new Date(0)}});
  const chunks:Buffer[]=[];
  const done=new Promise<Buffer>((resolve,reject)=>{
    doc.on("data",(chunk:Buffer)=>chunks.push(chunk));
    doc.on("end",()=>resolve(Buffer.concat(chunks)));
    doc.on("error",reject);
  });
  for(const block of blocks){
    const heading=block.kind==="title"||block.kind==="heading";
    const font=unicode?fontRoot+(heading?"/DejaVuSans-Bold.ttf":"/DejaVuSans.ttf"):(heading?"Helvetica-Bold":"Helvetica");
    doc.font(font).fontSize(block.kind==="title"?23:block.kind==="heading"?15:block.kind==="code"?9:11).fillColor(heading?"#163A32":"#202B33");
    if(heading&&doc.y>doc.page.height-doc.page.margins.bottom-80)doc.addPage();
    doc.text((block.kind==="bullet"?"• ":"")+block.text,{lineGap:3,indent:block.kind==="bullet"?10:0});
    if(block.kind!=="code")doc.moveDown(heading?0.65:0.4);
  }
  doc.end();
  return done;
}

export async function renderZoeGeneratedDocument(format:ZoeDocumentFormat,markdown:string){
  const blocks=zoeDocumentBlocks(markdown),stem=zoeDocumentFilename(blocks);
  let bytes:Uint8Array;
  if(format==="pdf")bytes=await renderPdf(blocks);
  else if(format==="docx")bytes=await createZoeWordDocument(blocks);
  else {
    // Text-document bundle only. Source/folder archives remain owned by the
    // existing project archive endpoint, never by model-supplied paths.
    const {default:JSZip}=await import("jszip");
    const zip=new JSZip();
    zip.file(stem+".md",markdown,{date:new Date("2000-01-01T00:00:00Z")});
    bytes=await zip.generateAsync({type:"uint8array",compression:"DEFLATE"});
  }
  return {bytes,originalFileName:stem+"."+format,mimeType:ZOE_DOCUMENT_MIME[format]};
}
