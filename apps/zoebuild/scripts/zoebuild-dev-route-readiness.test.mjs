import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {verifyNativePreviewRoutes} from './zoebuild-dev-route-readiness.mjs';

async function withServer(handler,run){
  const requests=[];
  const server=createServer((req,res)=>{requests.push({path:req.url,method:req.method,headers:req.headers});handler(req,res);});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  try{return await run(server.address().port,requests);}
  finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
}
const denial=(req,res)=>{
  const authority=req.url==='/api/internal/build/preview-source-authority';
  res.writeHead(authority?403:401,{'Content-Type':'application/json'});
  res.end(JSON.stringify(authority?{ok:false}:{ok:false,code:'BUILD_AUTH_REQUIRED'}));
};

test('serial warmup uses only synthetic unauthenticated POSTs and exact denial contracts',async()=>{
  await withServer(denial,async(port,requests)=>{
    const lines=[];
    assert.equal(await verifyNativePreviewRoutes({port,report:x=>lines.push(x)}),true);
    assert.equal(requests.length,6);
    assert.equal(requests[0].path,'/api/internal/build/preview-source-authority');
    assert.deepEqual(requests.slice(1).map(x=>x.path.split('/').at(-1)),['start','read-access','update','renew-access','hmr-ticket']);
    for(const x of requests){
      assert.equal(x.method,'POST');
      assert.equal(x.headers.cookie,undefined);assert.equal(x.headers.authorization,undefined);
      assert.equal(x.headers['x-zoebuild-preview-authority'],undefined);
      assert.equal(x.headers.origin,`http://localhost:${port}`);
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
    assert.equal(await verifyNativePreviewRoutes({port,report:x=>lines.push(x)}),false);
    assert.equal(requests.length,2);
    assert.match(lines.join('\n'),/unexpected_response/);
    assert.doesNotMatch(lines.join('\n'),/UNEXPECTED_PRIVATE_DETAIL/);
  });
});

test('redirect is not followed even if the destination would return a valid denial',async()=>{
  await withServer((_req,res)=>{res.writeHead(307,{Location:'/unexpected', 'Content-Type':'application/json'});res.end('{}');},async(port,requests)=>{
    assert.equal(await verifyNativePreviewRoutes({port}),false);
    assert.equal(requests.length,1);
  });
});

test('wall-clock timeout and stop predicate prevent further probes',async()=>{
  await withServer((_req,_res)=>{},async(port,requests)=>{
    const lines=[];
    assert.equal(await verifyNativePreviewRoutes({port,report:x=>lines.push(x),routeTimeoutMs:40,totalTimeoutMs:100}),false);
    assert.match(lines.join('\n'),/timeout/);assert.equal(requests.length,1);
    assert.equal(await verifyNativePreviewRoutes({port,mayContinue:()=>false}),false);
    assert.equal(requests.length,1);
  });
});
