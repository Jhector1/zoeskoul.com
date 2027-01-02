/** Trusted operator CLI, not a browser route. No publication in validate/status.
 * Run in a reviewed Payment release environment under its existing runtime role.
 * Host operator authorization is required; actorId is audit attribution, not a credential.
 */
import {readFileSync} from "node:fs";
import {reviewMailPolicyRelease} from "../src/platform/mailPolicyRelease";

async function main(){
  const [command,...args]=process.argv.slice(2);
  if(command==="validate" && args.length===1){
    console.log(JSON.stringify(reviewMailPolicyRelease(readFileSync(args[0]!)),null,2));
    return;
  }
  if(!((command==="status" && args.length===1)||(command==="publish" && args.length===5)))throw Error("MAIL_POLICY_USAGE");
  const [cluster,file,sha,expected,actorId]=args;
  if(!/^[1-9][0-9]{15,19}$/.test(cluster!) || process.env.PAYMENT_DB_SYSTEM_ID!==cluster || process.env.PAYMENT_ENVIRONMENT!=="live" || process.env.PAYMENT_DATABASE!=="zoeskoul")throw Error("MAIL_POLICY_TARGET_REFUSED");
  const reviewed=command==="publish"?reviewMailPolicyRelease(readFileSync(file!),sha):undefined;
  if(command==="publish" && (!/^[a-zA-Z0-9_-]{3,191}$/.test(actorId!)||actorId!.length>160||!(expected==="absent"||/^[a-zA-Z0-9_-]{1,64}$/.test(expected!))))throw Error("MAIL_POLICY_APPROVAL_REFUSED");
  // Only import runtime authority/DB after local validation.
  const {prisma}=await import("@zoeskoul/db");
  const {paymentWork}=await import("../src/security");
  const {readOptionalPolicyRevision}=await import("@zoeskoul/platform-server/billing/platformCapabilityPolicy");
  const {parseMailPolicy,publishMailPolicy}=await import("../src/platform/mailResources");
  try{
    const result=await paymentWork("platform",async()=>{
      const [identity]=await prisma.$queryRaw<{cluster:string;db:string;login:string;primary:boolean}[]>`
        SELECT system_identifier::text AS cluster,current_database()::text AS db,session_user::text AS login,NOT pg_is_in_recovery() AS primary FROM pg_control_system()`;
      if(!identity||identity.cluster!==cluster||identity.db!=="zoeskoul"||identity.login!=="zoeskoul_payment"||!identity.primary)throw Error("MAIL_POLICY_TARGET_REFUSED");
      const current=await readOptionalPolicyRevision(prisma,"mail_resources",parseMailPolicy);
      if(command==="status")return {cluster,current,publication:"NOT_PERFORMED"};
      const expectedRevisionId=expected==="absent"?null:expected!;
      if((current?.id??null)!==expectedRevisionId)throw Error("MAIL_POLICY_HEAD_CHANGED");
      const actor=await prisma.user.findUnique({where:{id:actorId!},select:{roles:true}});
      if(!actor?.roles.includes("admin"))throw Error("MAIL_POLICY_ADMIN_REFUSED");
      const revision=await publishMailPolicy({client:prisma,expectedRevisionId,actorId:actorId!,configuration:reviewed!.configuration});
      return {revisionId:revision.id,sha256:reviewed!.sha256,publication:"COMMITTED"};
    });
    console.log(JSON.stringify(result,null,2));
  }finally{await prisma.$disconnect();}
}
main().catch(()=>{console.error("MAIL_POLICY_OPERATION_FAILED_OR_RESULT_UNCERTAIN; read current head before any retry");process.exitCode=1;});
