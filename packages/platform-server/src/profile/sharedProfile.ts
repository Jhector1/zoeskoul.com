import type {PrismaClient} from "@zoeskoul/db";
export function normalizeProfileName(name:string){return name.trim();}
export function validProfileName(name:string){return name.length>0&&name.length<=60;}
export async function saveSharedProfile(client:PrismaClient,userId:string,data:{name:string;image?:string|null}){
 const name=normalizeProfileName(data.name);
 if(!userId||!validProfileName(name))throw Error("PROFILE_UPDATE_INVALID");
 return client.user.update({where:{id:userId},data:{name,...(data.image===undefined?{}:{image:data.image})},select:{id:true,name:true,email:true,image:true}});
}
