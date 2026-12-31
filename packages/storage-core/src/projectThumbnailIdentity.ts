import {createHash} from "node:crypto";
export type ProjectThumbnailScope=Readonly<{userId:string;buildProjectId:string;sourceVersion:number}>;
export function thumbnailKey(scope:ProjectThumbnailScope){
  if(!scope.userId||! /^[A-Za-z0-9_-]{4,128}$/.test(scope.buildProjectId)||!Number.isSafeInteger(scope.sourceVersion)||scope.sourceVersion<1)throw new Error("Invalid thumbnail scope.");
  const owner=createHash("sha256").update(scope.userId).digest("hex");
  return `project-thumbnails/${owner}/${scope.buildProjectId}/${scope.sourceVersion}/homepage-v1`;
}

export {assertProjectThumbnailJpeg} from "@zoeskoul/build-executor-contracts";
export function thumbnailJournalId(key:string){return "thumbnail-write:"+createHash("sha256").update(key).digest("hex");}
