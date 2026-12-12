/** Normal funded execution can automatically apply only the first independent database.
 * An enabled editor auto-apply choice is required. A plan or a paid request alone is never a DDL grant; the caller must still
 * verify the candidate and execute the durable admission/ticket sequence. */
export function shouldAutomaticallyApplyInitialDevelopment(input:Readonly<{automaticVerification:boolean;autoApplyRequested:boolean;initialDevelopmentEligible:boolean}>):boolean {
 return input.automaticVerification&&input.autoApplyRequested&&input.initialDevelopmentEligible;
}
/** No retries here. The durable journal, exact verification and transactional
 * writer own authorization, readiness and recovery. A rejected port is terminal. */
export async function runInitialDevelopmentApply<T>(port:Readonly<{
 verify():Promise<void>; admit():Promise<void>; allocate():Promise<string>;
 issue():Promise<string>; dispatch(ticket:string):Promise<void>;
 confirm(resourceId:string):Promise<void>; beforePromotion():Promise<void>; promote():Promise<T>;
}>):Promise<T>{
 await port.verify();await port.admit();await port.verify();
 const resourceId=await port.allocate();if(!resourceId)throw Error("APP_DATABASE_DEVELOPMENT_MIGRATION_RECONCILIATION_REQUIRED");
 await port.verify();const ticket=await port.issue();await port.dispatch(ticket);
 await port.verify();await port.confirm(resourceId);await port.beforePromotion();return port.promote();
}
/** A succeeded, exact unpromoted journal is a promotion-only recovery path.
 * Deliberately has no allocation, ticket issuance or migration dispatch port. */
export async function runVerifiedDevelopmentPromotionRecovery<T>(port:Readonly<{
 verify():Promise<void>;confirm():Promise<void>;beforePromotion():Promise<void>;promote():Promise<T>;
}>):Promise<T>{
 await port.verify();await port.confirm();await port.verify();await port.beforePromotion();return port.promote();
}
