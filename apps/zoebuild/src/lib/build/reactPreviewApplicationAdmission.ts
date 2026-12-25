import "server-only";
import { ZOEBUILD_TIMING as timing } from "@zoeskoul/build-executor-contracts";
import {createHash,randomBytes} from "node:crypto";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {DURABLE_PREVIEW_GRANT_ABSOLUTE_MS,DURABLE_PREVIEW_GRANT_IDLE_MS} from "./reactPreviewDevelopmentDurableGrant";

export const NATIVE_PREVIEW_ADMISSION_PATH="/.well-known/zoebuild/admit";
export const NATIVE_PREVIEW_SESSION_COOKIE="__Host-zoebuild-preview-session";
export const NATIVE_PREVIEW_CHALLENGE_MS=timing.authorization.admissionChallengeMs;
const CHALLENGE=/^dpa1\.[A-Za-z0-9_-]{43}$/;
const ID=/^[A-Za-z0-9_-]{1,128}$/;
const PREVIEW=/^preview_[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type ChallengeIdentity=Readonly<{userId:string;buildProjectId:string;previewId:string;sourceVersion:number;
  applicationHost:string;editorOrigin:string;requestedPath:string}>;
type ChallengeRow=ChallengeIdentity&Readonly<{id:string}>;
const digest=(value:string)=>createHash("sha256").update(value,"utf8").digest("hex");
function validIdentity(value:ChallengeIdentity):boolean {
  return ID.test(value.userId)&&ID.test(value.buildProjectId)&&PREVIEW.test(value.previewId)&&
    Number.isSafeInteger(value.sourceVersion)&&value.sourceVersion>=1&&
    /^[a-z0-9.-]{1,253}$/.test(value.applicationHost)&&
    /^https:\/\/[a-z0-9.-]{1,253}$/.test(value.editorOrigin)&&
    value.requestedPath.startsWith("/")&&!value.requestedPath.startsWith("//")&&value.requestedPath.length<=4096&&!/[\r\n\\]/.test(value.requestedPath);
}

export async function createNativePreviewAdmissionChallenge(identity:ChallengeIdentity):Promise<string> {
  if(!validIdentity(identity))throw new Error("NATIVE_PREVIEW_ADMISSION_DENIED");
  const token="dpa1."+randomBytes(32).toString("base64url");
  const expiresAt=new Date(Date.now()+NATIVE_PREVIEW_CHALLENGE_MS);
  await prisma.$executeRaw`
    INSERT INTO "BuildDevelopmentPreviewAdmissionChallenge"
      ("id","userId","buildProjectId","previewId","sourceVersion","applicationHost","editorOrigin","requestedPath","expiresAt")
    VALUES (${digest(token)},${identity.userId},${identity.buildProjectId},${identity.previewId},${identity.sourceVersion},
      ${identity.applicationHost},${identity.editorOrigin},${identity.requestedPath},${expiresAt})
  `;
  return token;
}

export async function consumeNativePreviewAdmissionChallenge(input:Readonly<{
  token:string;applicationHost:string;editorOrigin:string;buildProjectId:string;
}>):Promise<Readonly<{sessionToken:string;identity:ChallengeIdentity}>> {
  if(!CHALLENGE.test(input.token)||!ID.test(input.buildProjectId)||
      !/^[a-z0-9.-]{1,253}$/.test(input.applicationHost)||!/^https:\/\/[a-z0-9.-]{1,253}$/.test(input.editorOrigin))
    throw new Error("NATIVE_PREVIEW_ADMISSION_DENIED");
  const sessionToken="dpg1."+randomBytes(32).toString("base64url");
  const now=new Date(),expiresAt=new Date(now.getTime()+DURABLE_PREVIEW_GRANT_IDLE_MS);
  const absoluteExpiresAt=new Date(now.getTime()+DURABLE_PREVIEW_GRANT_ABSOLUTE_MS);
  const identity=await prisma.$transaction(async transaction=>{
    const rows=await transaction.$queryRaw<ChallengeRow[]>`
      UPDATE "BuildDevelopmentPreviewAdmissionChallenge"
      SET "consumedAt"=NOW()
      WHERE "id"=${digest(input.token)} AND "buildProjectId"=${input.buildProjectId}
        AND "applicationHost"=${input.applicationHost} AND "editorOrigin"=${input.editorOrigin}
        AND "consumedAt" IS NULL AND "revokedAt" IS NULL AND "expiresAt">NOW()
      RETURNING "id","userId","buildProjectId","previewId","sourceVersion","applicationHost","editorOrigin","requestedPath"
    `;
    const row=rows[0];
    if(!row||!validIdentity(row))throw new Error("NATIVE_PREVIEW_ADMISSION_DENIED");
    await transaction.$executeRaw`
      INSERT INTO "BuildDevelopmentPreviewReadGrant"
        ("id","userId","buildProjectId","previewId","sourceVersionFloor","expiresAt","absoluteExpiresAt","updatedAt")
      VALUES (${digest(sessionToken)},${row.userId},${row.buildProjectId},${row.previewId},${row.sourceVersion},
        ${expiresAt},${absoluteExpiresAt},${now})
    `;
    return row;
  });
  return {sessionToken,identity};
}

export function nativePreviewSessionSetCookie(token:string):string {
  if(!/^dpg1\.[A-Za-z0-9_-]{43}$/.test(token))throw new Error("NATIVE_PREVIEW_ADMISSION_DENIED");
  return `${NATIVE_PREVIEW_SESSION_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=None; Partitioned`;
}

export function readNativePreviewSessionCookie(header:string|null):string|null {
  if(!header)return null;
  const matches=header.split(";").map(value=>value.trim()).filter(value=>value.startsWith(`${NATIVE_PREVIEW_SESSION_COOKIE}=`));
  if(matches.length!==1)return null;
  const token=matches[0]!.slice(NATIVE_PREVIEW_SESSION_COOKIE.length+1);
  return /^dpg1\.[A-Za-z0-9_-]{43}$/.test(token)?token:null;
}

export function applicationCookieHeader(header:string|null):string {
  if(!header)return "";
  const result:string[]=[];
  for(const raw of header.split(";")){
    const value=raw.trim(),separator=value.indexOf("=");
    if(separator<1)throw new Error("INVALID_APPLICATION_COOKIE");
    const name=value.slice(0,separator);
    if(!/^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,128}$/.test(name))throw new Error("INVALID_APPLICATION_COOKIE");
    if(name.toLowerCase().startsWith("__host-zoebuild-")||name.toLowerCase().startsWith("__secure-zoebuild-"))continue;
    if(/[\r\n\u0000-\u001f\u007f]/.test(value)||value.length>4096)throw new Error("INVALID_APPLICATION_COOKIE");
    result.push(value);
  }
  const joined=result.join("; ");
  if(joined.length>8192)throw new Error("INVALID_APPLICATION_COOKIE");
  return joined;
}
