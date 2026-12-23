import {BuildMediaR2Error} from "@zoeskoul/build-application";
import {MediaHttpError} from "./privateMediaTransport";

/** Only explicitly read-only preparation calls may emit this marker. Never
 * wrap optimizer claims/writes, verification or the atomic source commit. */
export class ManagedReplacementReadUnavailable extends Error {
 constructor(){super("MANAGED_REPLACEMENT_READ_UNAVAILABLE");}
}
export async function readForManagedReplacement<T>(read:()=>Promise<T>):Promise<T>{
 try{return await read();}catch(error){
  if((error instanceof BuildMediaR2Error&&(error.code==="BUILD_MEDIA_R2_NETWORK_UNAVAILABLE"||(error.code==="BUILD_MEDIA_R2_READ_FAILED"&&error.status!==null&&[408,429,500,502,503,504].includes(error.status))))||
     (error instanceof MediaHttpError&&((error.status===503&&error.code==="BUILD_MEDIA_RATE_LIMIT_UNAVAILABLE")||(error.status===429&&error.code==="BUILD_MEDIA_RATE_LIMITED"))))throw new ManagedReplacementReadUnavailable();
  throw error;
 }
}
