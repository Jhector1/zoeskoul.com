import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { signupContextForCallback, type SignupContext } from "@zoeskoul/app-config/signup-product";

type Scope = { context?: SignupContext; accountsFlow?: string };
const signupScope = new AsyncLocalStorage<Scope>();

/** The Auth.js redirect callback resolves its callback cookie before user creation.
 * Scope this metadata to the actual OAuth callback request; never keep it globally. */
export function withSignupCallback<T>(request: Request, run: () => T): T {
  const path = new URL(request.url).pathname;
  if (!/^\/api\/auth\/callback\/(google|keycloak)$/.test(path)) return run();
  return signupScope.run({}, run);
}

export function rememberSignupCallback(validatedCallback: string, accountsFlow?: string): void {
  const scope = signupScope.getStore();
  if (scope && !scope.context) {scope.context = signupContextForCallback(validatedCallback);scope.accountsFlow = accountsFlow;}
}

export function currentSignupContext(): SignupContext {
  return signupScope.getStore()?.context ?? { product: "zoeskoul", locale: "en" };
}

export function currentAccountsFlow():string|undefined {return signupScope.getStore()?.accountsFlow;}
