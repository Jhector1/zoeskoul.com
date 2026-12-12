import ts from "typescript";
import {zoeSourceSha256} from "./zoeExactSourcePatch";
import {ZOE_FRAMEWORK_REFERENCE} from "./zoeFrameworkReference.generated";

type JsonRecord=Record<string,unknown>;
function record(value:unknown):value is JsonRecord{return !!value&&typeof value==="object"&&!Array.isArray(value);}

/** Reference evidence is selected by the effective manifest on every step.
 * A matching direct version is not proof of an installed transitive graph.
 * The signed dependency preparation and isolated compiler remain authoritative.
 * This module reads no filesystem, registry, secrets or model-supplied paths. */
export function zoeFrameworkApiReference(manifestText:string|undefined){
  if(manifestText===undefined)return undefined;
  let manifest:unknown;
  try{manifest=JSON.parse(manifestText);}catch{return undefined;}
  if(!record(manifest))return undefined;
  // Do not apply a release reference to a manifest which can override the
  // dependency graph, even when the direct package versions happen to match.
  if(["overrides","resolutions","pnpm","packageExtensions","patchedDependencies"].some(k=>Object.hasOwn(manifest,k)))return undefined;
  const sections=[manifest.dependencies,manifest.devDependencies,manifest.optionalDependencies,manifest.peerDependencies].filter(record);
  for(const [name,version] of Object.entries(ZOE_FRAMEWORK_REFERENCE.requiredDirect)){
    const declarations=sections.filter(s=>Object.hasOwn(s,name)).map(s=>s[name]);
    if(declarations.length!==1||declarations[0]!==version)return undefined;
  }
  for(const p of ZOE_FRAMEWORK_REFERENCE.observedPackages){
    if(sections.some(s=>Object.hasOwn(s,p.name)&&s[p.name]!==p.version))return undefined;
  }
  return ZOE_FRAMEWORK_REFERENCE;
}

type CompilerLocation=Readonly<{path:string;code?:string;line?:number;column?:number}>;
/** Source-derived semantic subjects from exact compiler locations. These are
 * not raw tsc prose, a typechecker result, or a synthesized application edit.
 * Attribute only direct calls of the imported public createServerFn symbol.
 * The agent must still reason about scope and validate the complete candidate. */
export function zoeFrameworkRepairSubjects(
  reference:ReturnType<typeof zoeFrameworkApiReference>,
  diagnostics:readonly CompilerLocation[],
  drafts:ReadonlyMap<string,{content:string}>,
){
  if(!reference)return [];
  const result:Array<{path:string;line:number;column:number;code:"TS2339";sourceMember:string;sourceOffset:number;sha256:string;sourcePattern:"direct-call-of-imported-createServerFn";observedValidatorMembers:readonly string[];authority:"source-derived-and-version-matched-reference-only"}>=[];
  const parsed=new Map<string,{file:ts.SourceFile;names:Set<string>;sha256:string}>();
  for(const d of diagnostics){
    if(d.code!=="TS2339"||typeof d.line!=="number"||!Number.isSafeInteger(d.line)||d.line<1||typeof d.column!=="number"||!Number.isSafeInteger(d.column)||d.column<1||! /\.[cm]?tsx?$/.test(d.path))continue;
    const text=drafts.get(d.path)?.content;if(text===undefined)continue;
    let current=parsed.get(d.path);
    if(!current){
      const file=ts.createSourceFile(d.path,text,ts.ScriptTarget.Latest,true),names=new Set<string>();
      for(const statement of file.statements){
        if(!ts.isImportDeclaration(statement)||!ts.isStringLiteral(statement.moduleSpecifier)||statement.moduleSpecifier.text!=="@tanstack/react-start")continue;
        const clause=statement.importClause,bindings=clause?.namedBindings;
        if(clause?.isTypeOnly||!bindings||!ts.isNamedImports(bindings))continue;
        for(const item of bindings.elements)if(!item.isTypeOnly&&(item.propertyName??item.name).text==="createServerFn")names.add(item.name.text);
      }
      current={file,names,sha256:zoeSourceSha256(text)};parsed.set(d.path,current);
    }
    const {file,names,sha256}=current;if(!names.size)continue;
    const starts=file.getLineStarts();if(d.line>starts.length)continue;
    const offset=starts[d.line-1]!+d.column-1;
    if(offset>= (starts[d.line]??text.length))continue;
    const line=d.line,column=d.column;
    function visit(node:ts.Node){
      if(offset<node.getFullStart()||offset>=node.getEnd())return;
      if(ts.isPropertyAccessExpression(node)&&offset>=node.name.getStart(file)&&offset<node.name.getEnd()&&ts.isCallExpression(node.expression)&&ts.isIdentifier(node.expression.expression)&&names.has(node.expression.expression.text)&&ts.isIdentifier(node.name)&&/^[A-Za-z_$][A-Za-z0-9_$]{0,79}$/.test(node.name.text)){
        result.push({path:d.path,line,column,code:"TS2339",sourceMember:node.name.text,sourceOffset:node.name.getStart(file),sha256,sourcePattern:"direct-call-of-imported-createServerFn",observedValidatorMembers:reference!.validatorMembers,authority:"source-derived-and-version-matched-reference-only"});return;
      }
      ts.forEachChild(node,visit);
    }
    visit(file);
  }
  return result;
}
