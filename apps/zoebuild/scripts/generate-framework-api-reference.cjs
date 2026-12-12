#!/usr/bin/env node
// Release tooling. Input is operator-reviewed discovery, never a project or model payload.
// No code from the dependency tree is executed. TypeScript only parses declaration text.
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {createRequire} = require('node:module');
const ts = createRequire(path.resolve(process.cwd(), 'package.json'))('typescript');
const sha = value => createHash('sha256').update(value).digest('hex');
const need = (ok, code) => {if(!ok)throw Error(code);};
const [reportPath, templatePath, outputPath] = process.argv.slice(2);
need(reportPath && templatePath && outputPath, 'USAGE: generator <reviewed-cache-json> <registered-template-ts> <output-ts>');
const raw = fs.readFileSync(reportPath);
const report = JSON.parse(raw);
need(report.format==='zoebuild-framework-cache-discovery-v1' && report.authority==='discovery-only-not-candidate-bound' && Array.isArray(report.layers) && Array.isArray(report.packages),'DISCOVERY_FORMAT_REFUSED');
const hex=/^[a-f0-9]{64}$/;
const layers=new Set(report.layers.map(x=>{need(hex.test(x.key)&&hex.test(x.manifestSha256),'LAYER_IDENTITY_REFUSED');return x.key;}));
need(layers.size===report.layers.length && layers.size>0,'LAYER_SET_REFUSED');
for(const p of report.packages){
  need(typeof p.name==='string' && typeof p.version==='string' && /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(p.version) && Array.isArray(p.files)&&Array.isArray(p.layers)&&p.layers.length>0&&p.layers.every(k=>layers.has(k)),'PACKAGE_IDENTITY_REFUSED');
  need(new Set(p.files.map(f=>f.path)).size===p.files.length,'DUPLICATE_DECLARATION');
  for(const f of p.files)need(typeof f.path==='string' && /^dist\/esm\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.d\.ts$/.test(f.path) && typeof f.content==='string' && sha(f.content)===f.sha256 && Buffer.byteLength(f.content)<=256*1024,'DECLARATION_HASH_REFUSED');
  need(sha(JSON.stringify({name:p.name,version:p.version,files:p.files.map(f=>[f.path,f.sha256])}))===p.identity,'PACKAGE_DIGEST_REFUSED');
}
const template=ts.createSourceFile('template.ts',fs.readFileSync(templatePath,'utf8'),ts.ScriptTarget.Latest,true);
const packageTexts=[];
function walk(n){if(ts.isObjectLiteralExpression(n)){
 const props=new Map(n.properties.filter(ts.isPropertyAssignment).map(p=>[p.name.getText(template).replace(/^['"]|['"]$/g,''),p.initializer]));
 const p=props.get('path'),c=props.get('content');
 if(p&&c&&ts.isStringLiteral(p)&&p.text==='package.json'&&ts.isStringLiteral(c))packageTexts.push(c.text);
}ts.forEachChild(n,walk);}
walk(template);need(packageTexts.length===1,'REGISTERED_MANIFEST_REFUSED');
const manifest=JSON.parse(packageTexts[0]);
const direct={...manifest.dependencies,...manifest.devDependencies};
const roots=['@tanstack/react-start','@tanstack/react-router'];
const rootVariants=roots.map(name=>{const matches=report.packages.filter(p=>p.name===name&&p.version===direct[name]);need(matches.length===1,'DIRECT_VARIANT_AMBIGUOUS:'+name);return matches[0];});
const common=new Set([...layers].filter(k=>rootVariants.every(p=>p.layers.includes(k))));
need(common.size>0,'NO_COMMON_LAYER');
function packageFor(name){const matches=report.packages.filter(p=>p.name===name&&p.layers.some(k=>common.has(k)));need(matches.length===1&&[...common].every(k=>matches[0].layers.includes(k)),'TRANSITIVE_VARIANT_AMBIGUOUS:'+name);return matches[0];}
const selected=[...rootVariants, ...['@tanstack/start-client-core','@tanstack/react-start-server','@tanstack/start-server-core'].map(packageFor)];
const printer=ts.createPrinter({removeComments:true});
const compact=s=>s.replace(/\s+/g,' ').trim();
function file(pkg,name){const f=pkg.files.find(x=>x.path===name);need(f,'DECLARATION_MISSING:'+pkg.name+':'+name);const sf=ts.createSourceFile(name,f.content,ts.ScriptTarget.Latest,true);need(sf.parseDiagnostics.length===0,'DECLARATION_SYNTAX_REFUSED');return {pkg,f,sf};}
const pByName=n=>selected.find(p=>p.name===n);
const core=file(pByName('@tanstack/start-client-core'),'dist/esm/createServerFn.d.ts');
function named(src,name){const nodes=src.sf.statements.filter(n=>n.name&&n.name.getText(src.sf)===name);need(nodes.length===1,'SYMBOL_AMBIGUOUS:'+name);return nodes[0];}
function signature(src,name){return compact(printer.printNode(ts.EmitHint.Unspecified,named(src,name),src.sf));}
function entry(src,text){return {package:src.pkg.name,version:src.pkg.version,declarationPath:src.f.path,declarationSha256:src.f.sha256,signature:text};}
const validator=named(core,'ServerFnValidator');need(ts.isInterfaceDeclaration(validator),'VALIDATOR_INTERFACE_REFUSED');
const members=validator.members.map(m=>m.name&&m.name.getText(core.sf)).filter(Boolean);
need(members.length>0&&members.every(x=>/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(x)),'VALIDATOR_MEMBER_REFUSED');
// Selected API shapes only; the full dependency declaration is not copied into every model call.
const declarations=[entry(core,['ServerFnOptions','Method','ServerFnValidator','ServerFnAfterValidator','ServerFnHandler','ServerFnBuilder','ServerFnCtx','RequiredFetcherDataOptions','OptionalFetcherDataOptions','ServerFnStrict','ServerFnStrictOutput','ServerFnReturnType','ServerFn'].map(x=>signature(core,x)).join('\n'))];
function exportedNames(src,allow){const names=new Set();for(const n of src.sf.statements){if(!ts.isExportDeclaration(n)||!n.exportClause||!ts.isNamedExports(n.exportClause))continue;for(const e of n.exportClause.elements)if(allow.includes(e.name.text))names.add(e.name.text);}return [...names].sort();}
const start=file(pByName('@tanstack/react-start'),'dist/esm/index.d.ts');
const router=file(pByName('@tanstack/react-router'),'dist/esm/index.d.ts');
const server=file(pByName('@tanstack/start-server-core'),'dist/esm/request-response.d.ts');
const serverEntry=file(pByName('@tanstack/react-start'),'dist/esm/server.d.ts');
const serverBridge=file(pByName('@tanstack/react-start-server'),'dist/esm/index.d.ts');
const rootCoreExport=start.sf.statements.some(n=>ts.isExportDeclaration(n)&&n.moduleSpecifier&&n.moduleSpecifier.getText(start.sf).replace(/['"]/g,'')==='@tanstack/start-client-core'&&n.exportClause&&ts.isNamedExports(n.exportClause)&&n.exportClause.elements.some(e=>e.name.text==='createServerFn'));
need(rootCoreExport,'SERVER_FUNCTION_REEXPORT_NOT_ESTABLISHED');
function starExport(src,to){return src.sf.statements.some(n=>ts.isExportDeclaration(n)&&!n.exportClause&&n.moduleSpecifier&&n.moduleSpecifier.getText(src.sf).replace(/['"]/g,'')===to);}
need(starExport(serverEntry,'@tanstack/react-start-server')&&starExport(serverBridge,'@tanstack/start-server-core'),'SERVER_REEXPORT_NOT_ESTABLISHED');
const serverIndex=file(pByName('@tanstack/start-server-core'),'dist/esm/index.d.ts');need(starExport(serverIndex,'./request-response.js'),'REQUEST_EXPORT_NOT_ESTABLISHED');
const startNames=exportedNames(start,['createServerFn','createServerOnlyFn','createClientOnlyFn','createMiddleware','createCsrfMiddleware','useServerFn']);
const routerNames=exportedNames(router,['createFileRoute','createRootRoute','createRootRouteWithContext','createRouter','Link','Outlet','HeadContent','Scripts','redirect','useNavigate','useRouter','useLoaderData','useSearch','useParams']);
const serverNames=exportedNames(server,['getRequest','getRequestHeader','getCookie','getCookies','setCookie','deleteCookie','setResponseHeader','setResponseStatus','getRequestUrl']);
need(startNames.includes('createServerFn')&&routerNames.includes('createFileRoute')&&serverNames.includes('getCookie')&&serverNames.includes('setCookie'),'ESSENTIAL_EXPORTS_MISSING');
declarations.push(entry(start,'Named exports: '+startNames.join(', ')),entry(router,'Named exports: '+routerNames.join(', ')),entry(server,'Named exports reachable from @tanstack/react-start/server: '+serverNames.join(', ')));
const result={format:'zoe-framework-reference-v1',authority:'version-matched-discovery-reference-not-candidate-attestation',reportSha256:sha(raw),requiredDirect:Object.fromEntries(roots.map(n=>[n,direct[n]])),observedPackages:selected.map(p=>({name:p.name,version:p.version,identity:p.identity})),validatorMembers:members,declarations};
const output='// Generated by generate-framework-api-reference.cjs from reviewed dependency declaration discovery. Do not edit by hand.\nexport const ZOE_FRAMEWORK_REFERENCE = '+JSON.stringify(result,null,2)+' as const;\n';
need(Buffer.byteLength(JSON.stringify(result))<=12000,'REFERENCE_CONTEXT_BUDGET_EXCEEDED');
fs.writeFileSync(outputPath,output,{flag:'wx',mode:0o644});
console.log('FRAMEWORK_REFERENCE_GENERATED=PASS DECLARATIONS='+declarations.length+' VALIDATOR_MEMBERS='+members.join(','));
