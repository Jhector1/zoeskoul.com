import { expect, it } from "vitest";
import { inspectZoeDraftSyntax, inspectZoeDraftStructuralCompiler, inspectZoeDraftRelativeImports } from "./zoeDraftSyntax";

it("reports JSX in a TypeScript data file at its actual location", () => {
  const path = "src/data/projects.ts";
  const source = "export const projects = [\n  { title: <strong>Studio</strong> },\n];";
  expect(inspectZoeDraftSyntax(path, source)).toContainEqual(expect.objectContaining({
    path, line: 2, column: 27, code: "TS1161", message: "Unterminated regular expression literal.",
  }));
  expect(inspectZoeDraftSyntax("src/data/projects.tsx", source)).toEqual([]);
});

it.each(["js", "jsx", "ts", "tsx"])("reports malformed %s without resolving imports", extension => {
  const path = `src/routes/index.${extension}`;
  expect(inspectZoeDraftSyntax(path, 'import x from "./missing";\nconst y = ;')).toEqual([
    { path, line: 2, column: 11, code: "TS1109", message: "Expression expected.",
      excerpt: "const y = ;", startColumn: 1 },
  ]);
});

it("includes the exact bounded source line for over-escaped regex syntax errors",()=>{
  const path="src/components/Sections.tsx";
  const source="export function Section(){return null}\nconst tokens=html.match(/<!--[\\\\s\\\\S]*?-->|<\\\\/?[a-z][^>]*>|[^<]+/gi)||[]\n";
  const [diagnostic]=inspectZoeDraftSyntax(path,source);
  expect(diagnostic).toMatchObject({path,line:2,code:expect.stringMatching(/^TS\d+$/),
    excerpt:source.split("\n")[1],startColumn:1});
  expect(diagnostic?.column).toBeGreaterThan(0);
});


it("reports duplicate JSX and local conflicting properties, without resolving imports",()=>{
 const source='import {Missing} from "./missing";\ntype Props={onAdjust:(v:string)=>void;onAdjust:(v:number)=>void};\nexport const View=()=> <Missing onAdjust={1} onAdjust={2}/>;';
 const diagnostics=inspectZoeDraftStructuralCompiler("src/routes/index.tsx",source);
 expect(diagnostics.map(d=>d.code)).toEqual(expect.arrayContaining(["TS17001","TS2300","TS2717"]));
 expect(diagnostics.every(d=>d.path==="src/routes/index.tsx"&&d.line>0&&d.column>0)).toBe(true);
 expect(diagnostics.some(d=>d.code==="TS2307")).toBe(false);
 expect(inspectZoeDraftStructuralCompiler("src/routes/index.tsx",'import {Missing} from "./missing"; export const View=()=> <Missing onAdjust={1}/>;')).toEqual([]);
});


it("identifies exact excess traversal in flat TanStack routes against the staged overlay",()=>{
 const files=new Set(["src/lib/commerce.ts","src/lib/cartSession.ts"]);
 const source='import { commerceRequest } from "../../lib/commerce";\nimport { getCartId } from "../../lib/cartSession";';
 const errors=inspectZoeDraftRelativeImports("src/routes/products.$handle.tsx",source,p=>files.has(p));
 expect(errors.map(e=>[e.code,e.line])).toEqual([["LOCAL_IMPORT_PATH",1],["LOCAL_IMPORT_PATH",2]]);
 expect(errors[0]?.message).toContain("Existing target: ../lib/commerce.");
 expect(errors[1]?.message).toContain("Existing target: ../lib/cartSession.");
 expect(inspectZoeDraftRelativeImports("src/routes/products.$handle.tsx",source.replaceAll("../../lib/","../lib/"),p=>files.has(p))).toEqual([]);
 files.add("lib/commerce.ts");
 expect(inspectZoeDraftRelativeImports("src/routes/products.$handle.tsx",source,p=>files.has(p))).toHaveLength(1);
});
it("does not guess missing or ambiguous targets, comments, queries or genuinely nested routes",()=>{
 const files=new Set(["src/lib/commerce.ts","src/lib/commerce/index.ts"]);
 const inspect=(path:string,source:string)=>inspectZoeDraftRelativeImports(path,source,p=>files.has(p));
 expect(inspect("src/routes/cart.tsx",'import "../../lib/commerce";')).toEqual([]);
 files.delete("src/lib/commerce/index.ts");
 expect(inspect("src/routes/cart.tsx",'// import "../../lib/commerce";\nimport "../../lib/commerce?raw";\nimport "../../lib/absent";')).toEqual([]);
 expect(inspect("src/routes/products/$handle.tsx",'import "../../lib/commerce";')).toEqual([]);
});
