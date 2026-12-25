/** Browser-safe vocabulary shared by the plan comparison and Admin API.
 * This is ordering and labeling only; it grants no capability. */
export const BUILDER_PLAN_FEATURE_ROWS=[
 {key:"chat",label:"AI chat"},
 {key:"ai_edit",label:"AI editing"},
 {key:"live_preview",label:"Live preview"},
 {key:"website",label:"AI websites"},
 {key:"image",label:"AI images"},
 {key:"publish",label:"Publish to ZoeBuild address"},
 {key:"custom_domain",label:"Connect own domain"},
 {key:"video",label:"AI videos"},
 {key:"full_stack",label:"Full-stack apps"},
 {key:"database",label:"Databases"},
 {key:"team",label:"Team collaboration"},
 {key:"advanced_deploy",label:"Advanced deployment"},
] as const;
export const BUILDER_CAPABILITY_KEYS=Object.freeze(BUILDER_PLAN_FEATURE_ROWS.map(row=>row.key));
export const BUILDER_CAPABILITY_PLANS=["free","basic","intermediate","advanced"] as const;
export const BUILDER_BRANDING_CAPABILITY_KEYS=[...BUILDER_CAPABILITY_KEYS,"remove_branding"] as const;

/** Public branding is a Free-plan presentation rule, not an authorization grant. */
export function builderPlanRemovesBranding(plan:typeof BUILDER_CAPABILITY_PLANS[number]):boolean {
 return plan!=="free";
}
