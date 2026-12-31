export {publicationIdentity,publicationOperationKey} from "@zoeskoul/storage-core/publicationIdentity";
export type HostingScope=Readonly<{ownerId:string;projectId:string}>;
export function validGeneration(value:unknown):value is string {
 return typeof value==="string" && /^(0|[1-9][0-9]{0,18})$/.test(value) && BigInt(value)<9223372036854775807n;
}
