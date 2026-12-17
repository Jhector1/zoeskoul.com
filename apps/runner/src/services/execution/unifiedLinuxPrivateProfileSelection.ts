import {createHash} from 'node:crypto';
import {environmentScopeKey,type EnvironmentScope} from './unifiedLinuxAdmission.js';
import {privatePersistentProfile,type PrivatePersistentProfile} from './unifiedLinuxPrivatePersistentProfile.js';
import type {LinuxPolicy} from './unifiedLinuxPolicy.js';
import type {UnifiedLinuxPrivatePersistentLifecycle} from './unifiedLinuxPrivatePersistentLifecycle.js';

export type PersistentLinuxMode=PrivatePersistentProfile['mode'];
type Authorize=(base:EnvironmentScope,mode:PersistentLinuxMode)=>LinuxPolicy;
/** Private composition boundary only. base is the authenticated, authorized
 * workspace, never a browser-supplied identity. The trusted resolver MUST
 * recheck operator, tenant, course and profile entitlement on every call;
 * the lifecycle's authority independently checks the derived scope. */
export function resolvePrivateProfileSelection(base:EnvironmentScope,requested:unknown,authorize:Authorize){
  const owned=Object.freeze({...base});
  const key=environmentScopeKey(owned);
  if(requested!=='standard'&&requested!=='administrator')throw Error('PRIVATE_PROFILE_INVALID');
  const selected=authorize(owned,requested);
  if(privatePersistentProfile(selected,process.env).mode!==requested)throw Error('PRIVATE_PROFILE_POLICY_MISMATCH');
  const policy=Object.freeze({capabilities:Object.freeze({...selected.capabilities}),limits:Object.freeze({...selected.limits})});
  // Domain-separated, stable identity. Profiles never change privileges on
  // the same registered container. No implicit adoption of older scopes.
  const workspaceId='unified-persistent-profile-v1:'+createHash('sha256').update(JSON.stringify([key,requested])).digest('hex');
  const scope=Object.freeze({tenantId:owned.tenantId,actorId:owned.actorId,workspaceId});
  return Object.freeze({mode:requested,scope,policy});
}
export function openPrivatePersistentProfile(controller:Pick<UnifiedLinuxPrivatePersistentLifecycle,'open'>,base:EnvironmentScope,requested:unknown,authorize:Authorize){
  const selected=resolvePrivateProfileSelection(base,requested,authorize);
  return controller.open(selected.scope,selected.policy);
}
