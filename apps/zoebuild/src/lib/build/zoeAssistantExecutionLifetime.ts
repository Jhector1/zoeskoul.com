/** Only the independent worker owns durable response retention.
 * Retention is not an authorization grant. */
export type ZoeAssistantRetain = (work:()=>Promise<void>)=>void;
