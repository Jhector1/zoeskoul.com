import type {BrowserFailureObservation} from "@zoeskoul/build-executor-contracts";
/** Internal, source-free evidence; never construct from candidate stdout. */
export class StandaloneRuntimeBrowserRejection extends Error {
 constructor(readonly evidence:Readonly<{artifactSha256:string;browserSha256:string;failedStep:number;observation?:BrowserFailureObservation}>){super("APP_DATABASE_RUNTIME_VERIFICATION_FAILED");this.name="StandaloneRuntimeBrowserRejection";}
}

/** Internal transport failure, emitted only after strict runtime cleanup. Never an assertion or success receipt. */
export class StandaloneRuntimeRelayFailure extends Error {
 constructor(readonly evidence:Readonly<{artifactSha256:string;browserSha256:string;code:"BROWSER_RELAY_FAILURE"}>){super("APP_DATABASE_RUNTIME_RELAY_FAILURE");this.name="StandaloneRuntimeRelayFailure";}
}
