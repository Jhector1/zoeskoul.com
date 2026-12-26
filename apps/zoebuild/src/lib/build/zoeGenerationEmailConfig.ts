import "server-only";
/** Deliberately opt-in at deployment time, after the additive migration and
 * the generation worker's existing shared Brevo credentials are verified. */
export function generationEmailEnabled(){return process.env.ZOEBUILD_GENERATION_EMAIL_ENABLED==="1";}
