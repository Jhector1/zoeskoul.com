import {createHash} from "node:crypto";
import type {ZoeAgentCheckpointState} from "./zoeAgentCheckpointState";
export function verificationRetryDraftDigest(state:ZoeAgentCheckpointState){return createHash("sha256").update(JSON.stringify([...state.stagedEdits].sort((a,b)=>a.path.localeCompare(b.path)))).digest("hex");}
export function canRetryVerificationOnly(state:ZoeAgentCheckpointState){return state.phase==="verification-pending"&&state.sourceScope===undefined&&!state.pendingImage&&state.stagedEdits.length>0&&state.observations.at(-1)?.action!=="shopify_content_approval";}
export function verificationRetryCheckpointCurrent(state:ZoeAgentCheckpointState,digest:unknown){return (canRetryVerificationOnly(state)||state.phase==="proposal-ready"&&state.sourceScope===undefined&&!state.pendingImage&&state.stagedEdits.length>0&&state.observations.at(-1)?.action!=="shopify_content_approval")&&typeof digest==="string"&&verificationRetryDraftDigest(state)===digest;}
