import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {verifyNativePreviewRoutes,nativeDevOrigins} from './zoebuild-dev-route-readiness.mjs';

async function withServer(handler,run){
  const requests=[];
  const server=createServer((req,res)=>{requests.push({path:req.url,method:req.method,headers:req.headers});handler(req,res);});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  try{return await run(server.address().port,requests);}
  finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
}
const env={ZOEBUILD_EDITOR_ORIGIN:'https://editor.example.com',ZOEBUILD_APPLICATION_PREVIEW_ORIGIN:'https://preview-example.net'};
const origins=nativeDevOrigins(env);
const verify=options=>verifyNativePreviewRoutes({...options,env});
const denialHeaders={'Cache-Control':'no-store'};
const denial=(req,res)=>{
  if(req.headers.host!==origins.editorHost){res.writeHead(req.headers.host===origins.unknownHost?421:req.method==='GET'?401:403,denialHeaders);res.end();return;}
  const authority=req.url==='/api/internal/build/preview-source-authority';
  res.writeHead(authority?403:401,{'Content-Type':'application/json'});
  res.end(JSON.stringify(authority?{ok:false}:{ok:false,code:'BUILD_AUTH_REQUIRED'}));
};

test('serial warmup uses synthetic unauthenticated control and native origin probes',async()=>{
  await withServer(denial,async(port,requests)=>{
    const lines=[];
    assert.equal(await verify({port,report:x=>lines.push(x)}),true);
    assert.equal(requests.length,8);
    assert.equal(requests[0].path,'/api/internal/build/preview-source-authority');
    assert.deepEqual(requests.slice(1,5).map(x=>x.path.split('/').at(-1)),['start','read-access','update','hmr-ticket']);
    for(const x of requests){
      assert.equal(x.method,x.path==='/'?'GET':'POST');
      assert.equal(x.headers.cookie,undefined);assert.equal(x.headers.authorization,undefined);
      assert.equal(x.headers['x-zoebuild-preview-authority'],undefined);
      assert.equal(x.headers.origin,x.headers.host===origins.editorHost?origins.editorOrigin:undefined);
      assert.equal(x.headers['x-forwarded-host'],x.headers.host);
      assert.equal(x.headers['x-forwarded-proto'],'https');
    }
    assert.equal(lines.at(-1),'ZOEBUILD_DEV_ROUTE_READINESS=PASS');
  });
});

test('JSON 401 with a wrong code fails closed and does not expose response text',async()=>{
  await withServer((req,res)=>{
    if(req.url.includes('/start')){res.writeHead(401,{'Content-Type':'application/json'});res.end(JSON.stringify({ok:false,code:'UNEXPECTED_PRIVATE_DETAIL'}));return;}
    denial(req,res);
  },async(port,requests)=>{
    const lines=[];
    assert.equal(await verify({port,report:x=>lines.push(x)}),false);
    assert.equal(requests.length,2);
    assert.match(lines.join('\n'),/unexpected_response/);
    assert.doesNotMatch(lines.join('\n'),/UNEXPECTED_PRIVATE_DETAIL/);
  });
});

test('redirect is not followed even if the destination would return a valid denial',async()=>{
  await withServer((_req,res)=>{res.writeHead(307,{Location:'/unexpected', 'Content-Type':'application/json'});res.end('{}');},async(port,requests)=>{
    assert.equal(await verify({port}),false);
    assert.equal(requests.length,1);
  });
});

test('wall-clock timeout and stop predicate prevent further probes',async()=>{
  await withServer((_req,_res)=>{},async(port,requests)=>{
    const lines=[];
    assert.equal(await verify({port,report:x=>lines.push(x),routeTimeoutMs:40,totalTimeoutMs:100}),false);
    assert.match(lines.join('\n'),/timeout/);assert.equal(requests.length,1);
    assert.equal(await verify({port,mayContinue:()=>false}),false);
    assert.equal(requests.length,1);
  });
});

test('a route can exceed its idle interval while compiling without repeat requests', async()=>{
  let activity=Date.now();
  await withServer((req,res)=>{
    if(req.url.includes('preview-source-authority'))setTimeout(()=>denial(req,res),180);
    else denial(req,res);
  },async(port,requests)=>{
    const progress=setInterval(()=>{activity=Date.now();},20);
    try {
      assert.equal(await verify({port,activity:()=>activity,routeTimeoutMs:70,totalTimeoutMs:1000}),true);
      assert.equal(requests.length,8);
    } finally {clearInterval(progress);}
  });
});

test('unexpected application root status fails readiness without cache recovery',async()=>{
  await withServer((req,res)=>{if(req.headers.host===origins.previewHost){res.writeHead(404,{'Content-Type':'text/html'});res.end('private body');return;}denial(req,res);},async(port,requests)=>{
    let failure;assert.equal(await verify({port,onFailure:x=>failure=x}),false);
    assert.deepEqual(failure,{route:'preview-root',ok:false,status:404,reason:'unexpected_status'});
    assert.equal(requests.length,6);
  });
});
test('native negative probes require no-store and never issue cookies',async()=>{
  await withServer((req,res)=>{if(req.headers.host===origins.previewHost){res.writeHead(401,{'Cache-Control':'no-store','Set-Cookie':'bad=1'});res.end();return;}denial(req,res);},async(port)=>{
    let failure;assert.equal(await verify({port,onFailure:x=>failure=x}),false);
    assert.deepEqual(failure,{route:'preview-root',ok:false,status:401,reason:'native_denial_contract'});
  });
});
test('missing HTTPS or overlapping configuration prevents every request',async()=>{
  await withServer(denial,async(port,requests)=>{
    assert.equal(await verifyNativePreviewRoutes({port,env:{}}),false);
    assert.equal(await verifyNativePreviewRoutes({port,env:{...env,ZOEBUILD_APPLICATION_PREVIEW_ORIGIN:'https://apps.example.com'}}),false);
    assert.equal(requests.length,0);
  });
});

test('native local suffix has exact editor and independent project hosts',()=>{
 const local={ZOEBUILD_EDITOR_ORIGIN:'https://zoebuild-editor.localhost',ZOEBUILD_APPLICATION_PREVIEW_ORIGIN:'https://localhost'};
 const origins=nativeDevOrigins(local);
 assert.equal(origins.editorHost,'zoebuild-editor.localhost');
 assert.match(origins.previewHost,/^p-[a-z2-7]+-[a-f0-9]{10}\.localhost$/);
 assert.throws(()=>nativeDevOrigins({...local,NODE_ENV:'production'}));
 assert.throws(()=>nativeDevOrigins({...local,ZOEBUILD_EDITOR_ORIGIN:'https://other.localhost'}));
});
