/** Server-owned deployment policy. No client-supplied stage overrides.
 * Required compiler, migration, isolation, runtime and rendering gates remain unconditional. */
export type ZoeGenerationStepPolicy = Readonly<{
  ordinaryFunctionalTesting: boolean;
  standaloneFunctionalTesting: boolean;
  standaloneAiBrowserDebugging: boolean;
  standaloneAutonomousFunctionalRepair: boolean;
}>;
export function defineZoeGenerationStepPolicy(value: ZoeGenerationStepPolicy): ZoeGenerationStepPolicy {
  if (!value || typeof value !== "object" || Object.keys(value).sort().join(",") !==
      "ordinaryFunctionalTesting,standaloneAiBrowserDebugging,standaloneAutonomousFunctionalRepair,standaloneFunctionalTesting" ||
      Object.values(value).some(flag => typeof flag !== "boolean")) {
    throw new Error("INVALID_GENERATION_STEP_POLICY");
  }
  if (!value.standaloneFunctionalTesting && (value.standaloneAiBrowserDebugging || value.standaloneAutonomousFunctionalRepair)) {
    throw new Error("BROWSER_REPAIR_REQUIRES_FUNCTIONAL_TESTING");
  }
  if (value.standaloneAiBrowserDebugging && !value.standaloneAutonomousFunctionalRepair) {
    throw new Error("BROWSER_DEBUG_REQUIRES_FUNCTIONAL_REPAIR");
  }
  return Object.freeze({...value});
}
export const zoeGenerationStepPolicy = defineZoeGenerationStepPolicy({
  ordinaryFunctionalTesting: false,
  standaloneFunctionalTesting: false,
  standaloneAiBrowserDebugging: false,
  standaloneAutonomousFunctionalRepair: false,
});
