import ts from "typescript";
import {posix} from "node:path";
import {zoeSourceLineExcerpt} from "./zoeProjectFileTools";

export type ZoeDraftSyntaxDiagnostic = Readonly<{
  path: string;
  line: number;
  column: number;
  code: string;
  message: string;
  /** Bounded exact source line around the diagnostic, omitted for secret-shaped files. */
  excerpt?: string;
  startColumn?: number;
}>;

function located(path:string,content:string,line:number,column:number,code:string,message:string):ZoeDraftSyntaxDiagnostic{
  const source=zoeSourceLineExcerpt(content,line,column);
  return {path,line,column,code,message,...(source?{excerpt:source.text,startColumn:source.startColumn}:{})};
}

/** Inspect just this file. No emit, project config, imports, filesystem or plugins. */
export function inspectZoeDraftSyntax(path: string, content: string): readonly ZoeDraftSyntaxDiagnostic[] {
  return inspectFile(path,content,false);
}

/** A deliberately narrow preflight, NOT a project typecheck. Missing imports
 * and missing standard libraries must not produce repair instructions. */
export function inspectZoeDraftStructuralCompiler(path:string,content:string):readonly ZoeDraftSyntaxDiagnostic[]{
  return inspectFile(path,content,true);
}

function inspectFile(path:string,content:string,structural:boolean):readonly ZoeDraftSyntaxDiagnostic[]{
  if (!/\.(?:[cm]?[jt]s|[jt]sx)$/i.test(path)) return [];
  const source = ts.createSourceFile(path, content, ts.ScriptTarget.Latest);
  const program = ts.createProgram([path], { noLib: true, noResolve: true, allowJs: true, noEmit: true, ...(structural?{jsx:ts.JsxEmit.Preserve,types:[]}: {}) }, {
    getSourceFile: name => name === path ? source : undefined,
    getDefaultLibFileName: () => "",
    getCurrentDirectory: () => "",
    getCanonicalFileName: name => name,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => "\n",
    fileExists: name => name === path,
    readFile: name => name === path ? content : undefined,
    writeFile: () => {},
  });
  const syntax=program.getSyntacticDiagnostics(source);
  // These compiler codes describe duplicate local declarations/attributes,
  // independent of the missing import graph. Never expose raw semantic text.
  const fixedMessages:Readonly<Record<number,string>>={17001:"Duplicate JSX attribute.",2300:"Duplicate identifier.",2717:"Conflicting subsequent property declaration."};
  const diagnostics=structural&&syntax.length===0?program.getSemanticDiagnostics(source).filter(d=>Object.prototype.hasOwnProperty.call(fixedMessages,d.code)):syntax;
  return diagnostics.slice(0, structural?8:4).map(diagnostic => {
    const location = source.getLineAndCharacterOfPosition(diagnostic.start ?? 0);
    return located(path,content,location.line + 1,location.character + 1,`TS${diagnostic.code}`,
      structural?(fixedMessages[diagnostic.code]??"TypeScript syntax rejected."):ts.flattenDiagnosticMessageText(diagnostic.messageText, " ").slice(0, 240));
  });
}

/** Narrow, snapshot-only preflight for excess parent traversal in static local imports.
 * Report only an absent target with exactly one existing alternative under src/.
 * Do not guess aliases, generated modules, plugin resources or package exports.
 * Never rewrite the draft or read the host filesystem. */
export function inspectZoeDraftRelativeImports(path:string,content:string,hasFile:(path:string)=>boolean):readonly ZoeDraftSyntaxDiagnostic[]{
  if(!path.startsWith("src/")||! /\.(?:[cm]?[jt]s|[jt]sx)$/.test(path))return [];
  const source=ts.createSourceFile(path,content,ts.ScriptTarget.Latest,true);
  const directory=posix.dirname(path);
  const resolve=(base:string)=>[base,...[".ts",".tsx",".js",".jsx",".mts",".mjs",".cts",".cjs",".json"].map(ext=>base+ext),...[".ts",".tsx",".js",".jsx",".mts",".mjs",".cts",".cjs"].map(ext=>base+"/index"+ext)].filter(hasFile);
  const diagnostics:ZoeDraftSyntaxDiagnostic[]=[];
  for(const statement of source.statements){
    if(!ts.isImportDeclaration(statement)&&!ts.isExportDeclaration(statement))continue;
    const node=statement.moduleSpecifier;
    if(!node||!ts.isStringLiteral(node))continue;
    const spec=node.text;
    if(!/^(?:\.\.\/){2,}[A-Za-z0-9_./-]+$/.test(spec)||spec.includes("//"))continue;
    const target=posix.normalize(posix.join(directory,spec));
    if(target.startsWith("src/")||target.startsWith("../")||target===".."||target==="."||resolve(target).length)continue;
    const alternative="src/"+target;
    if(resolve(alternative).length!==1)continue;
    const corrected=posix.relative(directory,alternative);
    if(!corrected.startsWith("../"))continue;
    const location=source.getLineAndCharacterOfPosition(node.getStart(source));
    diagnostics.push(located(path,content,location.line+1,location.character+1,"LOCAL_IMPORT_PATH",`Relative import ${spec} does not resolve in the snapshot. Existing target: ${corrected}. Dotted route filenames do not create directories. Inspect and correct the import before building.`));
    if(diagnostics.length>=8)break;
  }
  return diagnostics;
}
