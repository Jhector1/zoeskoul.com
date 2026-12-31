import {afterEach,describe,expect,it,vi} from "vitest";
import {chmodSync,linkSync,mkdtempSync,rmSync,symlinkSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
vi.mock("server-only",()=>({}));
import {resolveZoeGeminiVideoKey} from "@zoeskoul/ai-core/zoeGeminiVideoCredential";
const dirs:string[]=[];const key="a".repeat(39);
function fixture(value:unknown={apiKey:key}){const d=mkdtempSync(join(tmpdir(),"zoe-video-key-"));dirs.push(d);const p=join(d,"key.json");writeFileSync(p,JSON.stringify(value),{mode:0o600});return p;}
afterEach(()=>{for(const d of dirs.splice(0))rmSync(d,{recursive:true,force:true});});
describe("protected Gemini video credential",()=>{
 it("retains the environment contract and reads an exact private file",()=>{const p=fixture();expect(resolveZoeGeminiVideoKey({GEMINI_API_KEY:"fixture"})).toBe("fixture");expect(resolveZoeGeminiVideoKey({},p)).toBe(key);expect(resolveZoeGeminiVideoKey({GEMINI_API_KEY:key},p)).toBe(key);});
 it("accepts dotted authorization keys without accepting whitespace or controls",()=>{const auth="AQ."+"a".repeat(40);expect(resolveZoeGeminiVideoKey({},fixture({apiKey:auth}))).toBe(auth);for(const bad of [auth+"\n",auth+" ",auth+"\t",auth+"/",auth+"\r\n"])expect(resolveZoeGeminiVideoKey({},fixture({apiKey:bad}))).toBeUndefined();});
 it("rejects conflicting credentials, unsafe mode and hard/symbolic links",()=>{const p=fixture();expect(resolveZoeGeminiVideoKey({GEMINI_API_KEY:"other"},p)).toBeUndefined();chmodSync(p,0o644);expect(resolveZoeGeminiVideoKey({GEMINI_API_KEY:key},p)).toBeUndefined();chmodSync(p,0o600);symlinkSync(p,p+".link");expect(resolveZoeGeminiVideoKey({},p+".link")).toBeUndefined();linkSync(p,p+".hard");expect(resolveZoeGeminiVideoKey({},p)).toBeUndefined();});
 it("rejects invalid content, uses the environment only when the file is absent",()=>{for(const v of [{apiKey:"short"},{apiKey:key,extra:true},[]])expect(resolveZoeGeminiVideoKey({},fixture(v))).toBeUndefined();const p=fixture();expect(resolveZoeGeminiVideoKey({GEMINI_API_KEY:key},p+".absent")).toBe(key);expect(resolveZoeGeminiVideoKey({},p+".absent")).toBeUndefined();});
});
