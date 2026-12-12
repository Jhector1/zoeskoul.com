import { createHash } from "node:crypto";
import type { ProductionBuildJobRequestV1, TanstackWorkerArtifactV1 } from "@zoeskoul/build-executor-contracts";

/** Temporary operator-only lane. No new request fields or customer activation. */
export function shouldRunWorkerSmoke(request: ProductionBuildJobRequestV1, flag = process.env.ZOEBUILD_U18_PRIVATE_RUNTIME): boolean {
  if (!flag) return false;
  const snapshot = createHash("sha256").update(JSON.stringify({files:request.files,binaryFiles:request.binaryFiles ?? []}), "utf8").digest("hex");
  return flag === `cmwqiqnly0002eldlcafn1xjx:7:${snapshot}` &&
    request.buildProjectId === "cmwqiqnly0002eldlcafn1xjx" && request.sourceVersion === 7 &&
    request.stackId === "tanstack-start-v1" && request.templateId === "tanstack-start-v1";
}

/** Service-owned opt-in; never inferred from request fields or browser input. */
export function generalWorkerVerificationEnabled(pool = process.env.RUNNER_EXECUTION_POOL): boolean {
  return pool === "zoebuild";
}

export function workerVerificationSnapshot(request: ProductionBuildJobRequestV1): string {
  return createHash("sha256").update(JSON.stringify({files:request.files,binaryFiles:request.binaryFiles ?? []}), "utf8").digest("hex");
}

export const WORKER_REFERENCE_PROJECT = "zoebuild-u18-reference-fixture";
export const WORKER_REFERENCE_ACTOR = "operator:zoebuild-u18-reference-v1";
const REFERENCE_SNAPSHOT = "c75b365c27563a8e69b3d1991a6b3314a6ffd98b45ec4bf306514f54d696f978";
export const WORKER_REFERENCE_FLAG = `${WORKER_REFERENCE_PROJECT}:1:${REFERENCE_SNAPSHOT}`;
/** Separate opt-in; the managed-asset pilot gate above is unchanged. */
export function shouldRunReferenceWorkerSmoke(request: ProductionBuildJobRequestV1,
  flag = process.env.ZOEBUILD_U18_REFERENCE_RUNTIME): boolean {
  if (flag !== WORKER_REFERENCE_FLAG || request.buildProjectId !== WORKER_REFERENCE_PROJECT ||
      request.protocolVersion !== 1 || request.operation !== "production-build" || request.sourceVersion !== 1 ||
      request.stackId !== "tanstack-start-v1" || request.templateId !== "tanstack-start-v1" ||
      request.files.length !== 17 || (request.binaryFiles ?? []).length !== 0) return false;
  return createHash("sha256").update(JSON.stringify({files:request.files,binaryFiles:[]}), "utf8").digest("hex") === REFERENCE_SNAPSHOT;
}
/** The globally authenticated service route additionally requires a direct
 * loopback operator connection, not Express's proxy-derived req.ip. */
export function referenceOperatorAllowed(actor: unknown, peer: unknown, forwarded: boolean,
  pool = process.env.RUNNER_EXECUTION_POOL): boolean {
  return pool === "zoebuild" && actor === WORKER_REFERENCE_ACTOR && !forwarded &&
    (peer === "127.0.0.1" || peer === "::ffff:127.0.0.1" || peer === "::1");
}

/** Fixed trusted loopback server, never project scripts or generated runtime settings. */
const NODE_SERVER_WRAPPER = "// Trusted disposable acceptance adapter. Not yet a public hosting server.\nimport {createServer} from 'node:http';\nimport {readFile,lstat,realpath} from 'node:fs/promises';\nimport {resolve,join,extname,sep} from 'node:path';\nimport {pathToFileURL} from 'node:url';\nimport {Readable} from 'node:stream';\nimport {pipeline} from 'node:stream/promises';\nconst port=5173;\nconst hostedOrigin=process.argv[1];\nif(hostedOrigin!==undefined&&(!/^https:\\/\\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.(?:com|net|org|site|app|dev)$/.test(hostedOrigin)||hostedOrigin.split('.')[1].startsWith('xn--')||new URL(hostedOrigin).origin!==hostedOrigin))throw Error('HOSTED_ORIGIN_INVALID');\nconst root=await realpath('/workspace/dist'),client=join(root,'client'),server=join(root,'server');\nconst entry=join(server,'server.js');\nconst stat=await lstat(entry);\nif(!stat.isFile()||stat.isSymbolicLink()||await realpath(entry)!==entry)throw Error('COMPILED_ENTRY_UNSAFE');\nconst mod=await import(pathToFileURL(entry).href);\nconst handler=mod.default;\nif(!handler||typeof handler.fetch!=='function')throw Error('COMPILED_FETCH_EXPORT_UNRECOGNIZED');\nconst mime={'.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.mp4':'video/mp4','.ico':'image/x-icon','.woff':'font/woff','.woff2':'font/woff2','.json':'application/json'};\nconst origin=`http://127.0.0.1:${port}`;\nconst http=createServer(async(req,res)=>{\n try{\n  const raw=req.url??'/';if(!raw.startsWith('/')||raw.startsWith('//')||raw.includes('\\\\')||raw.includes('\\0')){res.writeHead(400).end();return;}\n  const claimed=req.headers['x-zoebuild-application-origin'];\n  const appOrigin=claimed===undefined?origin:claimed;\n  if(typeof appOrigin!=='string'||(appOrigin!==origin&&(hostedOrigin!==undefined?appOrigin!==hostedOrigin:!/^http:\\/\\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.sites\\.zoebuild\\.test$/.test(appOrigin)))){res.writeHead(400).end();return;}\n  const url=new URL(raw,appOrigin);if(url.origin!==appOrigin){res.writeHead(400).end();return;}\n  const decoded=decodeURIComponent(url.pathname);const parts=decoded.slice(1).split('/');\n  const valid=parts.every(x=>x&&x!=='.'&&x!=='..'&&!x.startsWith('.')&&!x.includes('\\\\')&&!x.includes('\\0'));\n  if(valid&&(req.method==='GET'||req.method==='HEAD')){\n   const candidate=resolve(client,...parts);const contentType=mime[extname(candidate)];\n   if(candidate.startsWith(client+sep)&&contentType){\n    const stat=await lstat(candidate).catch(e=>{if(e.code==='ENOENT'||e.code==='ENOTDIR')return null;throw e;});\n    if(stat?.isFile()&&!stat.isSymbolicLink()&&await realpath(candidate)===candidate){\n     const data=await readFile(candidate);res.writeHead(200,{'content-type':contentType,'content-length':data.length});res.end(req.method==='HEAD'?undefined:data);return;\n    }\n   }\n  }\n  const headers=new Headers();for(const [k,v] of Object.entries(req.headers)){if(v!==undefined&&!['connection','transfer-encoding','upgrade','host','forwarded','x-forwarded-host','x-forwarded-proto','x-zoebuild-application-origin'].includes(k))headers.set(k,Array.isArray(v)?v.join(', '):v);}\n  const method=req.method??'GET';const controller=new AbortController();req.once('aborted',()=>controller.abort());res.once('close',()=>{if(!res.writableEnded)controller.abort();});\n  const request=new Request(url,{method,headers,signal:controller.signal,...(method==='GET'||method==='HEAD'?{}:{body:Readable.toWeb(req),duplex:'half'})});\n  const response=await handler.fetch(request);if(!(response instanceof Response))throw Error('COMPILED_INVALID_RESPONSE');\n  for(const [k,v] of response.headers){if(!['connection','transfer-encoding','upgrade','set-cookie'].includes(k))res.setHeader(k,v);}\n  const cookies=response.headers.getSetCookie();if(cookies.length)res.setHeader('set-cookie',cookies);\n  res.statusCode=response.status;if(method==='HEAD'||!response.body){res.end();return;}\n  await pipeline(Readable.fromWeb(response.body),res);\n }catch{if(res.headersSent){res.destroy();return;}res.writeHead(500,{'content-type':'text/plain'}).end('Application execution failed');}\n});\nhttp.requestTimeout=15000;http.headersTimeout=10000;http.keepAliveTimeout=1000;\nhttp.listen(port,'127.0.0.1',()=>console.log('ZOEBUILD_NODE_SERVER_READY'));\n";
export function workerSmokeCommand(artifact: TanstackWorkerArtifactV1, _reference = false, _general = false): readonly string[] {
  if (artifact.type !== "node-server-bundle" || artifact.entrypoint !== "server.js" ||
      artifact.serverOutputPath !== "dist/server" || artifact.assetsOutputPath !== "dist/client" ||
      !artifact.files.some(f => f.path === "server/server.js" && f.data.length > 0) ||
      artifact.files.some(f => f.path === "server/wrangler.json" || f.path === "server/index.js")) {
    throw new Error("Invalid canonical Node server artifact.");
  }
  return ["node", "--input-type=module", "-e", NODE_SERVER_WRAPPER];
}

export function selectWorkerSmokeAssets(artifact: TanstackWorkerArtifactV1, html: string) {
  const candidates = artifact.files.filter(f => /^client\/(?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]+\.(?:m?js|css)$/.test(f.path) &&
    !f.path.split("/").some(p => p === "." || p === "..") &&
    (html.includes('"/'+f.path.slice(7)+'"') || html.includes("'/"+f.path.slice(7)+"'")));
  const js = candidates.find(f => /\.m?js$/.test(f.path));
  const css = candidates.find(f => /\.css$/.test(f.path));
  if (!js || !css) throw new Error("Missing referenced compiled smoke assets.");
  return [js,css] as const;
}
