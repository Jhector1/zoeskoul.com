import { spawn } from 'node:child_process';
import { workerSmokeCommand } from './tanstackWorkerRuntimePolicy.ts';
import { WEBSITE_NATIVE_BINARY_MIME_BY_EXTENSION } from './websiteBinaryAssets.ts';
// The exact same fixed trusted Node execution command used by Runner.
// Image-smoke only; hosting activation remains disabled until dependency closure and gateway admission.
const artifact={type:'node-server-bundle',serverOutputPath:'dist/server',assetsOutputPath:'dist/client',entrypoint:'server.js',files:[{path:'server/server.js',encoding:'base64',data:'YQ=='}]};
const [cmd,...args]=workerSmokeCommand(artifact,WEBSITE_NATIVE_BINARY_MIME_BY_EXTENSION);
const hostedOrigin=process.env.ZOEBUILD_HOSTED_APPLICATION_ORIGIN;
const child=spawn(cmd,hostedOrigin===undefined?args:[...args,hostedOrigin,'committed-gateway-v1'],{stdio:'inherit',cwd:'/workspace'});
for(const signal of ['SIGTERM','SIGINT'])process.on(signal,()=>child.kill(signal));
child.on('error',()=>{process.exitCode=1});
child.on('exit',(code)=>{process.exitCode=code===0?0:1});
