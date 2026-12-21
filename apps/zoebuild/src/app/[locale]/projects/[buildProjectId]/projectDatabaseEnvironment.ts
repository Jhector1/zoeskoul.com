export type DatabaseEnvironment="development"|"production";
export type DatabaseAllocation={environment:DatabaseEnvironment;status:"allocated"|"provisioning"|"unverified"};

/** Keep the chosen environment only while it has an allocated resource. */
export function selectedDatabaseEnvironment(
 databases:readonly DatabaseAllocation[],
 preferred:DatabaseEnvironment|null,
):DatabaseEnvironment|null{
 const available=(environment:DatabaseEnvironment)=>databases.some(d=>d.environment===environment&&d.status==="allocated");
 if(preferred&&available(preferred))return preferred;
 if(available("development"))return "development";
 if(available("production"))return "production";
 return null;
}
