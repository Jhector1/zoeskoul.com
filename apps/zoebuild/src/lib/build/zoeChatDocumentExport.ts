export type ZoeDocumentBlock = Readonly<{
  kind: "title" | "heading" | "paragraph" | "bullet" | "code";
  text: string;
}>;

const MAX_BYTES = 128 * 1024;
const clean = (value: string) => value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "");
const plain = (value: string) => value.replace(/\[([^\]\n]+)\]\(([^)\n]+)\)/g, "$1 ($2)")
  .replace(/\*\*([^*]+)\*\*/g, "$1").replace(/__([^_]+)__/g, "$1")
  .replace(/\x60([^\x60]+)\x60/g, "$1");
export function zoeDocumentBlocks(markdown: string): readonly ZoeDocumentBlock[] {
  if (!markdown.trim() || new TextEncoder().encode(markdown).length > MAX_BYTES)
    throw new Error("This response cannot be exported.");
  const blocks: ZoeDocumentBlock[] = [];
  let code = false, paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length) blocks.push({kind:"paragraph",text:plain(paragraph.join(" "))});
    paragraph = [];
  };
  for (const line of clean(markdown).replace(/\r\n?/g,"\n").split("\n")) {
    if (/^\s*```/.test(line)) {flush();code=!code;continue;}
    if (code) {blocks.push({kind:"code",text:line});continue;}
    if (!line.trim()) {flush();continue;}
    const heading = /^(#{1,6})\s+(.+)$/.exec(line);
    if (heading) {
      flush();
      blocks.push({kind:heading[1].length===1 && blocks.length===0?"title":"heading",text:plain(heading[2])});
      continue;
    }
    const bullet = /^\s*[-*+]\s+(.+)$/.exec(line);
    if (bullet) {flush();blocks.push({kind:"bullet",text:plain(bullet[1])});continue;}
    if (/^\s*\d+\.\s+/.test(line) || /^\s*\|/.test(line)) {
      flush();blocks.push({kind:"paragraph",text:plain(line.trim())});continue;
    }
    if (/^\s*[-*_]{3,}\s*$/.test(line)) {flush();continue;}
    paragraph.push(line.trim());
  }
  flush();
  if (!blocks.some(block=>block.text.trim())) throw Error("This response cannot be exported.");
  return blocks;
}

export function zoeDocumentFilename(blocks: readonly ZoeDocumentBlock[]): string {
  const title=blocks.find(block=>block.kind==="title"||block.kind==="heading")?.text??"Zoe document";
  return title.normalize("NFKD").replace(/[\u0300-\u036f]/g,"").replace(/[^a-zA-Z0-9]+/g,"-")
    .replace(/^-+|-+$/g,"").slice(0,64).toLowerCase().replace(/-+$/,"")||"zoe-document";
}

const escapeXml = (value:string) => value.replace(/[&<>"']/g, c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&apos;"}[c]!));
const XML='<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const NS="http://schemas.openxmlformats.org/wordprocessingml/2006/main";
export async function createZoeWordDocument(blocks: readonly ZoeDocumentBlock[]): Promise<Uint8Array> {
  const {default:JSZip} = await import("jszip");
  const zip=new JSZip();
  const add=(name:string,content:string)=>zip.file(name,content,{date:new Date("2000-01-01T00:00:00Z"),createFolders:false});
  add("[Content_Types].xml",XML+'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>');
  add("_rels/.rels",XML+'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  add("word/_rels/document.xml.rels",XML+'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>');
  const style=(id:string,name:string,paragraph:string,run:string,normal=false)=>'<w:style w:type="paragraph" w:styleId="'+id+'"'+(normal?' w:default="1"':'')+'><w:name w:val="'+name+'"/>'+(normal?"":'<w:basedOn w:val="Normal"/>')+'<w:pPr>'+paragraph+'</w:pPr><w:rPr>'+run+'</w:rPr></w:style>';
  add("word/styles.xml",XML+'<w:styles xmlns:w="'+NS+'">'+
    style("Normal","Normal",'<w:spacing w:after="140" w:line="288" w:lineRule="auto"/>','<w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/><w:sz w:val="22"/><w:color w:val="202B33"/>',true)+
    style("Title","Title",'<w:keepNext/><w:spacing w:after="320"/>','<w:b/><w:sz w:val="44"/><w:color w:val="163A32"/>')+
    style("Heading1","Heading 1",'<w:keepNext/><w:spacing w:before="280" w:after="100"/><w:outlineLvl w:val="0"/>','<w:b/><w:sz w:val="28"/><w:color w:val="163A32"/>')+
    style("Bullet","Bullet",'<w:ind w:left="360" w:hanging="180"/><w:spacing w:after="100"/>','')+
    style("Code","Code",'<w:spacing w:after="0"/>','<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/><w:sz w:val="18"/>')+'</w:styles>');
  const body=blocks.map(b=>{
    const id={title:"Title",heading:"Heading1",paragraph:"Normal",bullet:"Bullet",code:"Code"}[b.kind];
    const text=(b.kind==="bullet"?"• ":"")+b.text;
    return '<w:p><w:pPr><w:pStyle w:val="'+id+'"/></w:pPr><w:r><w:t xml:space="preserve">'+escapeXml(text)+'</w:t></w:r></w:p>';
  }).join("");
  add("word/document.xml",XML+'<w:document xmlns:w="'+NS+'"><w:body>'+body+'<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1080" w:right="1080" w:bottom="1080" w:left="1080"/></w:sectPr></w:body></w:document>');
  return zip.generateAsync({type:"uint8array",compression:"DEFLATE"});
}
