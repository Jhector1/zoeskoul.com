export const applicationMailPath="/.well-known/zoemail/v1";
export type FormRequest={formId:string;requestKey:string;email:string;message:string;website?:string;file?:{name:string;data:string}};
export function applicationMail(invoke:(data:Record<string,unknown>)=>Promise<unknown>=async data=>{
 const res=await fetch(applicationMailPath,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(data)});
 if(!res.ok)throw Error("SUBMISSION_UNAVAILABLE");return res.json();
}){
 return {
 submit:(form:FormRequest)=>invoke({...form,action:"submit"}),
 status:(formId:string,eventId:string)=>invoke({formId,eventId,action:"status"}),
 notify:(form:FormRequest)=>invoke({...form,action:"notify"}),
 render:(form:FormRequest)=>invoke({...form,action:"render"})
 };
}
