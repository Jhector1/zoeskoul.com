/** A bounded execution slice, not a lifetime task or model-output limit. */
export const ZOE_AGENT_STEPS_PER_SLICE = 12;
/** PostgreSQL INTEGER stores the next ordinal. No extra application lifetime cap. */
export const ZOE_AGENT_MAX_NEXT_STEP = 2_147_483_647;
export function zoeAgentExecutionEnd(nextStep: number, explicitResume: boolean): number {
  if (!Number.isSafeInteger(nextStep) || nextStep < 0 || nextStep > ZOE_AGENT_MAX_NEXT_STEP)
    throw Error("AGENT_CHECKPOINT_INVALID");
  if (nextStep === 0) return ZOE_AGENT_STEPS_PER_SLICE;
  if (nextStep % ZOE_AGENT_STEPS_PER_SLICE === 0 && !explicitResume) return nextStep;
  return Math.min(ZOE_AGENT_MAX_NEXT_STEP,
    (Math.floor(nextStep / ZOE_AGENT_STEPS_PER_SLICE) + 1) * ZOE_AGENT_STEPS_PER_SLICE);
}
