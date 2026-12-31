import {it,expect} from "vitest";
import {signed,sign,secret} from "./client";
import {serviceProof,wireDigest} from "@zoeskoul/app-config/service-proof";
const key="a".repeat(64);
it("separates hosting and delegation proofs",()=>{
 const {body,headers}=signed({projectId:"project",ownerId:"owner"},{op:"history"},key);
 const time=headers["x-hosting-time"],nonce=headers["x-hosting-id"];
 expect(headers["x-hosting-proof"]).toBe(sign(key,body,time,nonce));
 expect(sign(key,body,time,nonce)).not.toBe(sign(key,body+" ",time,nonce));
 expect(sign(key,body,time,nonce)).not.toBe(serviceProof("zoehosting-delegate-v1",key,"POST","/v1/hosting","zoebuild",wireDigest(body),time,nonce));
});
it("rejects reused service credentials",()=>{
 expect(()=>secret({ZOEHOSTING_BUILD_SECRET:key,ZOEHOSTING_DELEGATE_SECRET:key} as NodeJS.ProcessEnv)).toThrow();
});
