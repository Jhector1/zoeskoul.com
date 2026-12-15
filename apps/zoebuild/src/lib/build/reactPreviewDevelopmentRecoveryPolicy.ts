/** Browser-local recovery policy. It owns no credentials, URLs, or source. */

export type DevelopmentRecoveryDecision = Readonly<{
  attempt: number;
  retry: boolean;
  delayMs: number | null;
}>;

export function createDevelopmentRecoveryCircuit(input: Readonly<{
  maxFailures: number;
  baseDelayMs: number;
  maxDelayMs: number;
}>) {
  if (!Number.isSafeInteger(input.maxFailures) || input.maxFailures < 1 ||
      !Number.isSafeInteger(input.baseDelayMs) || input.baseDelayMs < 1 ||
      !Number.isSafeInteger(input.maxDelayMs) || input.maxDelayMs < input.baseDelayMs)
    throw new Error("Invalid development recovery policy.");
  let projectId: string | null = null;
  let failures = 0;
  let circuitOpen = false;

  function bindProject(nextProjectId: string) {
    if (!nextProjectId) throw new Error("Invalid development recovery project.");
    if (projectId === nextProjectId) return;
    projectId = nextProjectId;
    failures = 0;
    circuitOpen = false;
  }
  function fail(nextProjectId: string): DevelopmentRecoveryDecision {
    bindProject(nextProjectId);
    if (circuitOpen) return {attempt: failures, retry: false, delayMs: null};
    failures++;
    circuitOpen = failures >= input.maxFailures;
    return {
      attempt: failures,
      retry: !circuitOpen,
      delayMs: circuitOpen ? null : Math.min(
        input.maxDelayMs,
        input.baseDelayMs * 2 ** Math.max(0, failures - 1),
      ),
    };
  }
  /** A controller response or open WebSocket is not sufficient. Native mode
   * resets only after the retained iframe is bound and Vite confirms itself. */
  function meaningfulRecovery(nextProjectId: string) {
    if (projectId !== nextProjectId) return false;
    failures = 0;
    circuitOpen = false;
    return true;
  }
  // Explicit operator/user retry re-arms the circuit without claiming recovery.
  function resetForRetry(nextProjectId: string) {
    if (projectId !== nextProjectId) return false;
    failures = 0;
    circuitOpen = false;
    return true;
  }
  return {
    bindProject, fail, meaningfulRecovery, resetForRetry,
    snapshot: () => ({projectId, failures, circuitOpen}) as const,
  };
}

type ClosableSocket = Readonly<{ close(): void }>;
export type DevelopmentSocketFailure = Readonly<{
  handled: boolean;
  retry: boolean;
  attempt: number;
  delayMs: number | null;
  retainedActive: boolean;
}>;

/** Coordinates overlapping ticket rotations. A failed candidate never tears
 * down the still-active socket, and callbacks from retired sockets are inert. */
export function createDevelopmentHmrRotationCoordinator<T extends ClosableSocket>(input: Readonly<{
  maxFailures: number;
  baseDelayMs: number;
  maxDelayMs: number;
}>) {
  if (!Number.isSafeInteger(input.maxFailures) || input.maxFailures < 1 ||
      !Number.isSafeInteger(input.baseDelayMs) || input.baseDelayMs < 1 ||
      !Number.isSafeInteger(input.maxDelayMs) || input.maxDelayMs < input.baseDelayMs)
    throw new Error("Invalid HMR rotation policy.");
  let sequence = 0;
  let latestCandidate = 0;
  let active: Readonly<{id: number; socket: T}> | null = null;
  let failures = 0;
  let closed = false;
  let failedCandidate=0;
  let rotationFailures=0;
  let readmissionAfterActive=false;

  function beginAttempt() {
    if (closed || readmissionAfterActive) return null;
    latestCandidate = ++sequence;
    return latestCandidate;
  }
  function promote(id: number, socket: T) {
    if (closed || id !== latestCandidate || failedCandidate===id)
      return {accepted: false, retired: null} as const;
    const retired = active?.socket ?? null;
    active = {id, socket};
    rotationFailures=0;
    return {accepted: true, retired} as const;
  }
  function recordFailure(id: number, socket: T, requiresReadmission=false): DevelopmentSocketFailure {
    if (closed || id===failedCandidate)
      return {handled:false,retry:false,attempt:failures,delayMs:null,retainedActive:Boolean(active)};
    if (active && (active.id !== id || active.socket !== socket)) {
      if(id!==latestCandidate || id===active.id)return {handled:false,retry:false,attempt:failures,delayMs:null,retainedActive:true};
      failedCandidate=id;
      rotationFailures++;
      if(requiresReadmission)readmissionAfterActive=true;
      const retry=!readmissionAfterActive&&rotationFailures<=input.maxFailures;
      return {handled:true,retry,attempt:rotationFailures,delayMs:retry?Math.min(input.maxDelayMs,input.baseDelayMs*2**Math.max(0,rotationFailures-1)):null,retainedActive:true};
    }
    if (!active && id !== latestCandidate)
      return {handled:false,retry:false,attempt:failures,delayMs:null,retainedActive:false};
    if(id===latestCandidate)failedCandidate=id;
    if (active?.id === id && active.socket === socket) active = null;
    failures++;
    const retry = !requiresReadmission && !readmissionAfterActive && failures <= input.maxFailures;
    // A denied lease requires the existing fresh admission handoff.
    if(requiresReadmission)readmissionAfterActive=true;
    return {
      handled:true,retry,attempt:failures,
      delayMs:retry ? Math.min(input.maxDelayMs,
        input.baseDelayMs * 2 ** Math.max(0, failures - 1)) : null,
      retainedActive:false,
    };
  }
  function meaningfulRecovery(id: number, socket: T) {
    if (closed || active?.id !== id || active.socket !== socket) return false;
    failures = 0;
    return true;
  }
  function close() {
    if (closed) return null;
    closed = true;
    sequence++;
    latestCandidate = sequence;
    const socket = active?.socket ?? null;
    active = null;
    return socket;
  }
  return {beginAttempt,promote,recordFailure,meaningfulRecovery,close};
}

/** One browser-controller generation owns exactly one recovery handoff.
 * The existing per-project circuit bounds fresh development admissions.
 * Exhaustion stops admission; an explicit retry can re-arm the circuit. */
export function createDevelopmentRecoveryHandoff(decide:()=>DevelopmentRecoveryDecision) {
  let closed=false;
  return {
    request(maintenancePaused=false): Readonly<{kind:"development";delayMs:number}|{kind:"stopped"}|{kind:"deferred"}> | null {
      if(closed)return null;
      // Do not retire the controller or consume recovery budget while an
      // authenticated local/background generation or save owns the revision.
      if(maintenancePaused)return {kind:"deferred"};
      closed=true;
      const decision=decide();
      return decision.retry && decision.delayMs!==null
        ? {kind:"development",delayMs:decision.delayMs} : {kind:"stopped"};
    },
    close(){closed=true;},
  };
}
