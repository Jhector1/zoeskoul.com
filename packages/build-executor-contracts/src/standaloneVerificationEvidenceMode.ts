/** Canonical runtime evidence is the authenticated browser plan plus durable
 * database readback. It is no longer selected by deployment environment. */
export function standaloneVerificationEvidenceMode(_env:Readonly<Record<string,string|undefined>>={}, _expectedScope?:string):"browser-readback-v1" {
 return "browser-readback-v1";
}
