import "server-only";
import {AsyncLocalStorage} from "node:async_hooks";
import type {VerifiedAccountsIdentity} from "@zoeskoul/platform-auth";
const scope = new AsyncLocalStorage<VerifiedAccountsIdentity>();
/** Only the server-side exchange route enters this scope after consuming a
 * browser-bound ticket. Public Auth.js credentials requests cannot enter it. */
export const withVerifiedAccountsIdentity = <T>(identity:VerifiedAccountsIdentity,run:()=>T):T => scope.run(identity,run);
export const verifiedAccountsIdentity = () => scope.getStore() ?? null;
