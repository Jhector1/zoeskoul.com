import "server-only";
import {closeSync,constants,fstatSync,openSync,readSync} from "node:fs";
import {homedir} from "node:os";
import {join} from "node:path";

type Env=Readonly<Record<string,string|undefined>>;
const fileName="zoebuild-video-gemini.json";
const keyPattern=/^[A-Za-z0-9_.-]{20,512}$/;
/** Production video uses a protected file, or the existing environment contract.
 * An invalid/conflicting mounted credential is never silently ignored. Test and
 * local-development environments retain the existing environment-only contract. */
export function resolveZoeGeminiVideoKey(env:Env=process.env,secretPath:string|undefined=env===process.env&&env.NODE_ENV==="production"?join(homedir(),".zoeskoul","secrets",fileName):undefined):string|undefined {
  const fromEnv=env.GEMINI_API_KEY?.trim()||undefined;
  if(fromEnv&&/[\r\n]/.test(fromEnv))return undefined;
  if(!secretPath)return fromEnv;
  let fd:number|undefined;
  try{
    fd=openSync(secretPath,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    const st=fstatSync(fd);
    if(!st.isFile()||(st.mode&0o777)!==0o600||st.nlink!==1||st.size<1||st.size>4096||typeof process.getuid!=="function"||st.uid!==process.getuid())return undefined;
    const bytes=Buffer.alloc(4097);let length=0;
    while(length<bytes.length){const n=readSync(fd,bytes,length,bytes.length-length,null);if(!n)break;length+=n;}
    if(length>4096||length!==st.size)return undefined;
    const parsed:unknown=JSON.parse(bytes.subarray(0,length).toString("utf8"));
    if(!parsed||typeof parsed!=="object"||Array.isArray(parsed)||Object.keys(parsed).join(",")!=="apiKey")return undefined;
    const key=(parsed as {apiKey?:unknown}).apiKey;
    return typeof key==="string"&&keyPattern.test(key)&&(!fromEnv||fromEnv===key)?key:undefined;
  }catch(error){return error&&typeof error==="object"&&"code" in error&&error.code==="ENOENT"?fromEnv:undefined;}
  finally{if(fd!==undefined)closeSync(fd);}
}
