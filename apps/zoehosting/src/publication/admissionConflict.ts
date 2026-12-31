// Only for the bounded, database-only admission transactions. PostgreSQL
// reports a serialization abort on the raw project gate via Prisma P2010.
export function admissionConflict(error:unknown):boolean{
 if(!error||typeof error!=="object"||!("code" in error))return false;
 if(error.code==="P2002"||error.code==="P2034")return true;
 if(error.code!=="P2010"||!("meta" in error))return false;
 const meta=error.meta as {code?:unknown;driverAdapterError?:{cause?:{originalCode?:unknown}}}|undefined;
 return (meta?.driverAdapterError?.cause?.originalCode??meta?.code)==="40001";
}
