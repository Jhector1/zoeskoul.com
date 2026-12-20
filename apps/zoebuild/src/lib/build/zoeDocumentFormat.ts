/** Explicit standalone document intent; application features remain edits. */
export type ZoeDocumentFormat = "docx" | "pdf" | "zip";
export const ZOE_DOCUMENT_MIME: Readonly<Record<ZoeDocumentFormat,string>> = {pdf:"application/pdf",docx:"application/vnd.openxmlformats-officedocument.wordprocessingml.document",zip:"application/zip"};
export function requestedZoeDocumentFormat(prompt: string): ZoeDocumentFormat | null {
  prompt=prompt.normalize("NFKD").replace(/\p{M}/gu,"");
  if (!/\b(?:create|generate|write|prepare|draft|make|export|turn|convert|creer|generer|rediger|fe|kreye)\b/i.test(prompt)) return null;
  // Never present a response as a generated standalone file for an app feature.
  const target=prompt.replace(/\bjob application\b/gi,"");
  if (/\b(?:app|website|site|web page|landing page|button|feature|functionality|application|bouton)\b/i.test(target)) return null;
  if (/\b(?:download|export)\b/i.test(prompt)&&/\b(?:existing|uploaded|saved|project|folder|source|codebase)\b/i.test(prompt)) return null;
  if (/\bzip\b/i.test(prompt) && !/\b(?:source|project files|codebase|folder|existing files)\b/i.test(prompt)) return "zip";
  if (/\bpdf\b/i.test(prompt)) return "pdf";
  if (/\b(?:docx|word document|word file|document word|microsoft word|doc)\b/i.test(prompt)) return "docx";
  if (/\b(?:resume|cv|cover letter)\b/i.test(prompt)) return "docx";
  return null;
}
